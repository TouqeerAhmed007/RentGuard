// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Kumail. Optimized version of the lease lifecycle contract.
//   O1 struct packing     (uint96 amounts, uint40 timestamps, uint8 status/flags)
//   O2 bytes32 hashes     (CIDs are only emitted in EvidenceAnchored, never stored)
//   O3 custom errors      (instead of require strings)
//   O4 events, no history (the indexer rebuilds the timeline from events)
//   O5 immutable windows  (claim/response windows are immutable, hot fields cached)
// contracts/baseline/LeaseRegistry.sol has the same behaviour and external
// interface without these optimizations, for the gas comparison.

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {ILeaseRegistry} from "../shared/interfaces/ILeaseRegistry.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";
import {IDisputeResolver} from "../shared/interfaces/IDisputeResolver.sol";

contract LeaseRegistry is RentGuardRoles, ILeaseRegistry {
    /// Ended is never stored: a lease is Ended when it is Active and its end
    /// date has passed. Every function reads the status through _status().
    enum Status { None, Proposed, Active, Ended, Claimed, Disputed, Closed, Cancelled }

    // Evidence kinds, shared with DisputeResolver, the indexer and the UI.
    uint8 public constant KIND_LEASE_DOC = 0;
    uint8 public constant KIND_MOVE_IN = 1;
    uint8 public constant KIND_MOVE_OUT = 2;
    uint8 public constant KIND_CLAIM = 3;

    // Inspection flags, two bits per report: bit 0 move-in submitted by the
    // tenant, bit 1 move-in locked, bit 2 move-out by tenant, bit 3 move-out locked.
    uint8 private constant BY_TENANT = 1;
    uint8 private constant LOCKED = 2;

    // O1: 3 packed slots + 4 hash slots (the baseline uses 10 + 4 hash slots + 4 CID strings).
    struct Lease {
        // slot 0: 20 + 12 bytes
        address landlord;
        uint96 deposit;
        // slot 1: 20 + 12 bytes
        address tenant;
        uint96 claimAmount;
        // slot 2: 5 + 5 + 5 + 5 + 1 + 1 bytes
        uint40 start;
        uint40 end;
        uint40 responseDeadline;
        uint40 pauseMark;
        Status status;
        uint8 flags;
        // slots 3-6: lease doc, move-in, move-out, claim evidence (O2)
        bytes32[4] evidence;
    }

    /// Everything the frontend needs in one call, with Ended and the
    /// pause-adjusted deadlines already worked out.
    struct LeaseView {
        address landlord;
        address tenant;
        uint256 deposit;
        uint256 claimAmount;
        uint256 start;
        uint256 end;
        uint256 claimDeadline;
        uint256 responseDeadline;
        Status status;
        bool moveInByTenant;
        bool moveInLocked;
        bool moveOutByTenant;
        bool moveOutLocked;
    }

    error NotLandlord();
    error NotTenant();
    error NotParty();
    error NotResolver();
    error WrongState(Status current);
    error InvalidTenant();
    error InvalidAmount();
    error InvalidDates();
    error InvalidHash();
    error InvalidKind();
    error WrongDeposit();
    error WindowClosed();
    error WindowOpen();
    error EvidenceLocked();
    error HashMismatch();
    error CannotConfirmOwnReport();

    event LeaseProposed(uint256 indexed leaseId, address indexed landlord, address indexed tenant, uint256 deposit, uint256 start, uint256 end);
    event LeaseFunded(uint256 indexed leaseId, address indexed tenant, uint256 amount);
    event LeaseCancelled(uint256 indexed leaseId, address indexed by);
    event InspectionSubmitted(uint256 indexed leaseId, uint8 indexed kind, address indexed by);
    event InspectionConfirmed(uint256 indexed leaseId, uint8 indexed kind, address indexed by, bytes32 hash);
    event DepositReleased(uint256 indexed leaseId);
    event ClaimFiled(uint256 indexed leaseId, uint256 amount, uint256 responseDeadline);
    event ClaimAccepted(uint256 indexed leaseId, bool byTimeout);
    event ClaimDisputed(uint256 indexed leaseId);
    event TimeoutRefund(uint256 indexed leaseId);
    event LeaseClosed(uint256 indexed leaseId, uint256 toLandlord, uint256 toTenant);

    // O5: fixed at deployment, read from bytecode instead of storage.
    IDepositVault public immutable vault;
    IDisputeResolver public immutable resolver;
    uint256 public immutable claimWindow;
    uint256 public immutable responseWindow;

    uint256 public leaseCount;
    mapping(uint256 => Lease) private _leases;

    // Pause accounting: deadlines are pushed back by any time the registry
    // spent paused, so a pause can never make a party miss a window.
    uint40 private _pausedAt;
    uint40 private _pausedTotal;

    constructor(
        address admin,
        IDepositVault vault_,
        IDisputeResolver resolver_,
        uint256 claimWindow_,
        uint256 responseWindow_
    ) RentGuardRoles(admin) {
        if (address(vault_) == address(0) || address(resolver_) == address(0)) revert ZeroAddress();
        if (claimWindow_ == 0 || responseWindow_ == 0) revert InvalidDates();
        vault = vault_;
        resolver = resolver_;
        claimWindow = claimWindow_;
        responseWindow = responseWindow_;
    }

    // ------------------------------------------------------------ W1 propose / cancel

    function proposeLease(
        address tenant,
        uint256 deposit,
        uint256 start,
        uint256 end,
        bytes32 leaseDocHash,
        string calldata leaseDocCid
    ) external whenNotPaused returns (uint256 leaseId) {
        if (tenant == address(0) || tenant == msg.sender) revert InvalidTenant();
        if (deposit == 0 || deposit > type(uint96).max) revert InvalidAmount();
        if (end <= start || end <= block.timestamp || end > type(uint40).max) revert InvalidDates();
        if (leaseDocHash == bytes32(0)) revert InvalidHash();

        leaseId = ++leaseCount;
        {
            // Scoped so the storage pointer leaves the stack before the events.
            Lease storage l = _leases[leaseId];
            l.landlord = msg.sender;
            l.deposit = uint96(deposit);
            l.tenant = tenant;
            l.start = uint40(start);
            l.end = uint40(end);
            l.status = Status.Proposed;
            l.evidence[KIND_LEASE_DOC] = leaseDocHash;
        }

        emit LeaseProposed(leaseId, msg.sender, tenant, deposit, start, end);
        emit EvidenceAnchored(leaseId, KIND_LEASE_DOC, leaseDocHash, leaseDocCid);
    }

    /// Either party can walk away before the deposit is paid.
    function cancelProposal(uint256 leaseId) external whenNotPaused {
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Proposed) revert WrongState(s);
        if (msg.sender != l.landlord && msg.sender != l.tenant) revert NotParty();
        l.status = Status.Cancelled;
        emit LeaseCancelled(leaseId, msg.sender);
    }

    // ------------------------------------------------------------ W2 fund

    function acceptAndFund(uint256 leaseId) external payable whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Proposed) revert WrongState(s);
        if (msg.sender != l.tenant) revert NotTenant();
        if (msg.value != l.deposit) revert WrongDeposit();
        if (block.timestamp >= l.end) revert WindowClosed();

        // Effects before the external call (CEI).
        l.status = Status.Active;
        l.pauseMark = uint40(pausedTime());
        emit LeaseFunded(leaseId, msg.sender, msg.value);

        vault.lock{value: msg.value}(leaseId, l.landlord, msg.sender);
    }

    // ------------------------------------------------------------ W3 inspections

    /// Upload (or replace) the move-in or move-out report. The submitter is
    /// recorded and the other party has to confirm it; once confirmed it is
    /// locked for good (scenario S5). Every version stays visible through
    /// EvidenceAnchored events.
    function submitInspection(uint256 leaseId, uint8 kind, bytes32 hash, string calldata cid) external whenNotPaused {
        if (kind != KIND_MOVE_IN && kind != KIND_MOVE_OUT) revert InvalidKind();
        if (hash == bytes32(0)) revert InvalidHash();
        Lease storage l = _leases[leaseId];
        Status s = _status(l);
        if (kind == KIND_MOVE_IN) {
            if (s != Status.Active) revert WrongState(s);
        } else if (s != Status.Active && s != Status.Ended && s != Status.Claimed) {
            // Never while Disputed: the arbiter's evidence snapshot must hold.
            revert WrongState(s);
        }
        bool byTenant = _isTenant(l);

        uint8 shift = (kind - 1) * 2;
        uint8 f = l.flags;
        if ((f & (LOCKED << shift)) != 0) revert EvidenceLocked();
        f = byTenant ? f | (BY_TENANT << shift) : f & ~(BY_TENANT << shift);

        l.flags = f;
        l.evidence[kind] = hash;
        emit EvidenceAnchored(leaseId, kind, hash, cid);
        emit InspectionSubmitted(leaseId, kind, msg.sender);
    }

    /// The other party confirms the report it has seen. `expectedHash` stops the
    /// submitter from swapping the file just before the confirmation lands.
    function confirmInspection(uint256 leaseId, uint8 kind, bytes32 expectedHash) external whenNotPaused {
        if (kind != KIND_MOVE_IN && kind != KIND_MOVE_OUT) revert InvalidKind();
        Lease storage l = _leases[leaseId];
        Status s = _status(l);
        if (s != Status.Active && s != Status.Ended && s != Status.Claimed) revert WrongState(s);
        bool byTenant = _isTenant(l);

        bytes32 current = l.evidence[kind];
        if (current == bytes32(0)) revert InvalidHash();
        if (current != expectedHash) revert HashMismatch();
        uint8 shift = (kind - 1) * 2;
        uint8 f = l.flags;
        if ((f & (LOCKED << shift)) != 0) revert EvidenceLocked();
        bool submittedByTenant = (f & (BY_TENANT << shift)) != 0;
        if (submittedByTenant == byTenant) revert CannotConfirmOwnReport();

        l.flags = f | (LOCKED << shift);
        emit InspectionConfirmed(leaseId, kind, msg.sender, current);
    }

    // ------------------------------------------------------------ W4 release, W5 claim

    function releaseDeposit(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = _status(l);
        if (s != Status.Ended) revert WrongState(s);
        if (msg.sender != l.landlord) revert NotLandlord();
        emit DepositReleased(leaseId);
        _close(leaseId, l, 0, l.deposit);
    }

    function fileClaim(uint256 leaseId, uint256 amount, bytes32 evidenceHash, string calldata cid) external whenNotPaused {
        Lease storage l = _leases[leaseId];
        Status s = _status(l);
        if (s != Status.Ended) revert WrongState(s);
        if (msg.sender != l.landlord) revert NotLandlord();
        if (block.timestamp > _claimDeadline(l)) revert WindowClosed();
        if (amount == 0 || amount > l.deposit) revert InvalidAmount();
        if (evidenceHash == bytes32(0)) revert InvalidHash();

        uint40 deadline = uint40(block.timestamp + responseWindow);
        l.status = Status.Claimed;
        l.claimAmount = uint96(amount);
        l.responseDeadline = deadline;
        l.pauseMark = _pausedTotal; // not paused here (whenNotPaused), so this is pausedTime()
        l.evidence[KIND_CLAIM] = evidenceHash;

        emit EvidenceAnchored(leaseId, KIND_CLAIM, evidenceHash, cid);
        emit ClaimFiled(leaseId, amount, deadline);
    }

    // ------------------------------------------------------------ W6 respond

    function acceptClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Claimed) revert WrongState(s);
        if (msg.sender != l.tenant) revert NotTenant();
        uint256 claim = l.claimAmount;
        emit ClaimAccepted(leaseId, false);
        _close(leaseId, l, claim, l.deposit - claim);
    }

    function disputeClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Claimed) revert WrongState(s);
        if (msg.sender != l.tenant) revert NotTenant();
        if (block.timestamp > _responseDeadline(l)) revert WindowClosed();

        l.status = Status.Disputed; // effects first
        emit ClaimDisputed(leaseId);
        resolver.openDispute(leaseId, l.landlord, msg.sender, l.deposit, l.claimAmount);
    }

    // ------------------------------------------------------------ W7 ruling callback

    /// Called by DisputeResolver.resolve() after it told the vault to settle.
    function markResolved(uint256 leaseId, uint256 landlordShare, uint256 tenantShare) external override nonReentrant {
        if (msg.sender != address(resolver)) revert NotResolver();
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Disputed) revert WrongState(s);
        if (landlordShare + tenantShare != l.deposit) revert InvalidAmount();
        l.status = Status.Closed;
        emit LeaseClosed(leaseId, landlordShare, tenantShare);
    }

    // ------------------------------------------------------------ W8 timeouts (S3)

    /// Landlord stayed silent through the claim window: full refund to the tenant.
    function claimTimeoutRefund(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = _status(l);
        if (s != Status.Ended) revert WrongState(s);
        if (msg.sender != l.landlord && msg.sender != l.tenant) revert NotParty();
        if (block.timestamp <= _claimDeadline(l)) revert WindowOpen();
        emit TimeoutRefund(leaseId);
        _close(leaseId, l, 0, l.deposit);
    }

    /// Tenant stayed silent through the response window: the claim stands.
    function finalizeClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        Lease storage l = _leases[leaseId];
        Status s = l.status;
        if (s != Status.Claimed) revert WrongState(s);
        if (msg.sender != l.landlord && msg.sender != l.tenant) revert NotParty();
        if (block.timestamp <= _responseDeadline(l)) revert WindowOpen();
        uint256 claim = l.claimAmount;
        emit ClaimAccepted(leaseId, true);
        _close(leaseId, l, claim, l.deposit - claim);
    }

    // ------------------------------------------------------------ views

    function leaseEvidence(uint256 leaseId)
        external
        view
        override
        returns (bytes32 leaseDoc, bytes32 moveIn, bytes32 moveOut, bytes32 claimEvidence)
    {
        bytes32[4] storage e = _leases[leaseId].evidence;
        return (e[0], e[1], e[2], e[3]);
    }

    function statusOf(uint256 leaseId) external view returns (Status) {
        return _status(_leases[leaseId]);
    }

    function getLease(uint256 leaseId) external view returns (LeaseView memory v) {
        Lease storage l = _leases[leaseId];
        uint8 f = l.flags;
        v.landlord = l.landlord;
        v.tenant = l.tenant;
        v.deposit = l.deposit;
        v.claimAmount = l.claimAmount;
        v.start = l.start;
        v.end = l.end;
        v.status = _status(l);
        if (v.status != Status.None && v.status != Status.Proposed && v.status != Status.Cancelled) {
            v.claimDeadline = _claimDeadline(l);
        }
        if (l.responseDeadline != 0) v.responseDeadline = _responseDeadline(l);
        v.moveInByTenant = (f & BY_TENANT) != 0;
        v.moveInLocked = (f & LOCKED) != 0;
        v.moveOutByTenant = (f & (BY_TENANT << 2)) != 0;
        v.moveOutLocked = (f & (LOCKED << 2)) != 0;
    }

    /// Total seconds the registry has spent paused, including a pause in progress.
    function pausedTime() public view returns (uint256) {
        uint256 total = _pausedTotal;
        if (paused()) total += block.timestamp - _pausedAt;
        return total;
    }

    // ------------------------------------------------------------ internal

    function _status(Lease storage l) private view returns (Status s) {
        s = l.status;
        if (s == Status.Active && block.timestamp >= l.end) s = Status.Ended;
    }

    /// Reverts unless the caller is this lease's landlord or tenant.
    function _isTenant(Lease storage l) private view returns (bool) {
        if (msg.sender == l.tenant) return true;
        if (msg.sender == l.landlord) return false;
        revert NotParty();
    }

    function _claimDeadline(Lease storage l) private view returns (uint256) {
        return uint256(l.end) + claimWindow + (pausedTime() - l.pauseMark);
    }

    function _responseDeadline(Lease storage l) private view returns (uint256) {
        return uint256(l.responseDeadline) + (pausedTime() - l.pauseMark);
    }

    /// Single exit for money: state first, then one call to the vault, which
    /// only credits balances (pull payments). No ETH leaves during lifecycle calls.
    function _close(uint256 leaseId, Lease storage l, uint256 toLandlord, uint256 toTenant) private {
        l.status = Status.Closed;
        emit LeaseClosed(leaseId, toLandlord, toTenant);
        vault.settle(leaseId, toLandlord, toTenant);
    }

    function _pause() internal override {
        super._pause();
        _pausedAt = uint40(block.timestamp);
    }

    function _unpause() internal override {
        _pausedTotal += uint40(block.timestamp) - _pausedAt;
        _pausedAt = 0;
        super._unpause();
    }
}
