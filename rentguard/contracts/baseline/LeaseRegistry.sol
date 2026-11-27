// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Kumail. Deliberately straightforward baseline for gas comparison.
// Same behaviour, events and external interface as
// contracts/optimized/LeaseRegistry.sol, but:
//   - every struct field is uint256 / its own slot          (no O1 packing)
//   - IPFS CIDs are stored as strings next to the hashes    (no O2)
//   - require() with revert strings                         (no O3)
//   - every action is also pushed into an on-chain history  (no O4)
//   - windows are ordinary storage variables, fields re-read (no O5)

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {ILeaseRegistry} from "../shared/interfaces/ILeaseRegistry.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";
import {IDisputeResolver} from "../shared/interfaces/IDisputeResolver.sol";

contract LeaseRegistry is RentGuardRoles, ILeaseRegistry {
    enum Status { None, Proposed, Active, Ended, Claimed, Disputed, Closed, Cancelled }

    uint8 public constant KIND_LEASE_DOC = 0;
    uint8 public constant KIND_MOVE_IN = 1;
    uint8 public constant KIND_MOVE_OUT = 2;
    uint8 public constant KIND_CLAIM = 3;

    struct Lease {
        address landlord;
        address tenant;
        uint256 deposit;
        uint256 claimAmount;
        uint256 start;
        uint256 end;
        uint256 responseDeadline;
        uint256 pauseMark;
        uint256 status;
        bool moveInByTenant;
        bool moveInLocked;
        bool moveOutByTenant;
        bool moveOutLocked;
        bytes32[4] evidence;
        string[4] cids;
    }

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

    struct HistoryEntry {
        uint256 leaseId;
        address actor;
        string action;
        uint256 timestamp;
    }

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

    IDepositVault public vault;
    IDisputeResolver public resolver;
    uint256 public claimWindow;
    uint256 public responseWindow;

    uint256 public leaseCount;
    mapping(uint256 => Lease) private _leases;
    HistoryEntry[] public history;

    uint256 private _pausedAt;
    uint256 private _pausedTotal;

    constructor(
        address admin,
        IDepositVault vault_,
        IDisputeResolver resolver_,
        uint256 claimWindow_,
        uint256 responseWindow_
    ) RentGuardRoles(admin) {
        require(address(vault_) != address(0) && address(resolver_) != address(0), "zero address");
        require(claimWindow_ > 0 && responseWindow_ > 0, "invalid dates");
        vault = vault_;
        resolver = resolver_;
        claimWindow = claimWindow_;
        responseWindow = responseWindow_;
    }

    function proposeLease(
        address tenant,
        uint256 deposit,
        uint256 start,
        uint256 end,
        bytes32 leaseDocHash,
        string calldata leaseDocCid
    ) external whenNotPaused returns (uint256 leaseId) {
        require(tenant != address(0) && tenant != msg.sender, "invalid tenant");
        require(deposit > 0 && deposit <= type(uint96).max, "invalid amount");
        require(end > start && end > block.timestamp && end <= type(uint40).max, "invalid dates");
        require(leaseDocHash != bytes32(0), "invalid hash");

        leaseCount = leaseCount + 1;
        leaseId = leaseCount;
        _leases[leaseId].landlord = msg.sender;
        _leases[leaseId].tenant = tenant;
        _leases[leaseId].deposit = deposit;
        _leases[leaseId].start = start;
        _leases[leaseId].end = end;
        _leases[leaseId].status = uint256(Status.Proposed);
        _leases[leaseId].evidence[KIND_LEASE_DOC] = leaseDocHash;
        _leases[leaseId].cids[KIND_LEASE_DOC] = leaseDocCid;
        _record(leaseId, "proposeLease");

        emit LeaseProposed(leaseId, msg.sender, tenant, deposit, start, end);
        emit EvidenceAnchored(leaseId, KIND_LEASE_DOC, leaseDocHash, leaseDocCid);
    }

    function cancelProposal(uint256 leaseId) external whenNotPaused {
        require(_leases[leaseId].status == uint256(Status.Proposed), "wrong state");
        require(msg.sender == _leases[leaseId].landlord || msg.sender == _leases[leaseId].tenant, "not a party");
        _leases[leaseId].status = uint256(Status.Cancelled);
        _record(leaseId, "cancelProposal");
        emit LeaseCancelled(leaseId, msg.sender);
    }

    function acceptAndFund(uint256 leaseId) external payable whenNotPaused nonReentrant {
        require(_leases[leaseId].status == uint256(Status.Proposed), "wrong state");
        require(msg.sender == _leases[leaseId].tenant, "not tenant");
        require(msg.value == _leases[leaseId].deposit, "wrong deposit");
        require(block.timestamp < _leases[leaseId].end, "window closed");

        _leases[leaseId].status = uint256(Status.Active);
        _leases[leaseId].pauseMark = pausedTime();
        _record(leaseId, "acceptAndFund");
        emit LeaseFunded(leaseId, msg.sender, msg.value);

        vault.lock{value: msg.value}(leaseId, _leases[leaseId].landlord, _leases[leaseId].tenant);
    }

    function submitInspection(uint256 leaseId, uint8 kind, bytes32 hash, string calldata cid) external whenNotPaused {
        require(kind == KIND_MOVE_IN || kind == KIND_MOVE_OUT, "invalid kind");
        require(hash != bytes32(0), "invalid hash");
        if (kind == KIND_MOVE_IN) {
            require(statusOf(leaseId) == Status.Active, "wrong state");
        } else {
            require(
                statusOf(leaseId) == Status.Active || statusOf(leaseId) == Status.Ended || statusOf(leaseId) == Status.Claimed,
                "wrong state"
            );
        }
        require(msg.sender == _leases[leaseId].landlord || msg.sender == _leases[leaseId].tenant, "not a party");
        bool byTenant = msg.sender == _leases[leaseId].tenant;

        if (kind == KIND_MOVE_IN) {
            require(!_leases[leaseId].moveInLocked, "evidence locked");
            _leases[leaseId].moveInByTenant = byTenant;
        } else {
            require(!_leases[leaseId].moveOutLocked, "evidence locked");
            _leases[leaseId].moveOutByTenant = byTenant;
        }
        _leases[leaseId].evidence[kind] = hash;
        _leases[leaseId].cids[kind] = cid;
        _record(leaseId, "submitInspection");
        emit EvidenceAnchored(leaseId, kind, hash, cid);
        emit InspectionSubmitted(leaseId, kind, msg.sender);
    }

    function confirmInspection(uint256 leaseId, uint8 kind, bytes32 expectedHash) external whenNotPaused {
        require(kind == KIND_MOVE_IN || kind == KIND_MOVE_OUT, "invalid kind");
        require(
            statusOf(leaseId) == Status.Active || statusOf(leaseId) == Status.Ended || statusOf(leaseId) == Status.Claimed,
            "wrong state"
        );
        require(msg.sender == _leases[leaseId].landlord || msg.sender == _leases[leaseId].tenant, "not a party");
        require(_leases[leaseId].evidence[kind] != bytes32(0), "invalid hash");
        require(_leases[leaseId].evidence[kind] == expectedHash, "hash mismatch");
        bool byTenant = msg.sender == _leases[leaseId].tenant;
        if (kind == KIND_MOVE_IN) {
            require(!_leases[leaseId].moveInLocked, "evidence locked");
            require(_leases[leaseId].moveInByTenant != byTenant, "cannot confirm own report");
            _leases[leaseId].moveInLocked = true;
        } else {
            require(!_leases[leaseId].moveOutLocked, "evidence locked");
            require(_leases[leaseId].moveOutByTenant != byTenant, "cannot confirm own report");
            _leases[leaseId].moveOutLocked = true;
        }
        _record(leaseId, "confirmInspection");
        emit InspectionConfirmed(leaseId, kind, msg.sender, _leases[leaseId].evidence[kind]);
    }

    function releaseDeposit(uint256 leaseId) external whenNotPaused nonReentrant {
        require(statusOf(leaseId) == Status.Ended, "wrong state");
        require(msg.sender == _leases[leaseId].landlord, "not landlord");
        _record(leaseId, "releaseDeposit");
        emit DepositReleased(leaseId);
        _close(leaseId, 0, _leases[leaseId].deposit);
    }

    function fileClaim(uint256 leaseId, uint256 amount, bytes32 evidenceHash, string calldata cid) external whenNotPaused {
        require(statusOf(leaseId) == Status.Ended, "wrong state");
        require(msg.sender == _leases[leaseId].landlord, "not landlord");
        require(block.timestamp <= _claimDeadline(leaseId), "window closed");
        require(amount > 0 && amount <= _leases[leaseId].deposit, "invalid amount");
        require(evidenceHash != bytes32(0), "invalid hash");

        _leases[leaseId].status = uint256(Status.Claimed);
        _leases[leaseId].claimAmount = amount;
        _leases[leaseId].responseDeadline = block.timestamp + responseWindow;
        _leases[leaseId].pauseMark = pausedTime();
        _leases[leaseId].evidence[KIND_CLAIM] = evidenceHash;
        _leases[leaseId].cids[KIND_CLAIM] = cid;
        _record(leaseId, "fileClaim");

        emit EvidenceAnchored(leaseId, KIND_CLAIM, evidenceHash, cid);
        emit ClaimFiled(leaseId, amount, _leases[leaseId].responseDeadline);
    }

    function acceptClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        require(_leases[leaseId].status == uint256(Status.Claimed), "wrong state");
        require(msg.sender == _leases[leaseId].tenant, "not tenant");
        _record(leaseId, "acceptClaim");
        emit ClaimAccepted(leaseId, false);
        _close(leaseId, _leases[leaseId].claimAmount, _leases[leaseId].deposit - _leases[leaseId].claimAmount);
    }

    function disputeClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        require(_leases[leaseId].status == uint256(Status.Claimed), "wrong state");
        require(msg.sender == _leases[leaseId].tenant, "not tenant");
        require(block.timestamp <= _responseDeadline(leaseId), "window closed");

        _leases[leaseId].status = uint256(Status.Disputed);
        _record(leaseId, "disputeClaim");
        emit ClaimDisputed(leaseId);
        resolver.openDispute(
            leaseId,
            _leases[leaseId].landlord,
            _leases[leaseId].tenant,
            _leases[leaseId].deposit,
            _leases[leaseId].claimAmount
        );
    }

    function markResolved(uint256 leaseId, uint256 landlordShare, uint256 tenantShare) external override nonReentrant {
        require(msg.sender == address(resolver), "not resolver");
        require(_leases[leaseId].status == uint256(Status.Disputed), "wrong state");
        require(landlordShare + tenantShare == _leases[leaseId].deposit, "invalid amount");
        _leases[leaseId].status = uint256(Status.Closed);
        _record(leaseId, "markResolved");
        emit LeaseClosed(leaseId, landlordShare, tenantShare);
    }

    function claimTimeoutRefund(uint256 leaseId) external whenNotPaused nonReentrant {
        require(statusOf(leaseId) == Status.Ended, "wrong state");
        require(msg.sender == _leases[leaseId].landlord || msg.sender == _leases[leaseId].tenant, "not a party");
        require(block.timestamp > _claimDeadline(leaseId), "window still open");
        _record(leaseId, "claimTimeoutRefund");
        emit TimeoutRefund(leaseId);
        _close(leaseId, 0, _leases[leaseId].deposit);
    }

    function finalizeClaim(uint256 leaseId) external whenNotPaused nonReentrant {
        require(_leases[leaseId].status == uint256(Status.Claimed), "wrong state");
        require(msg.sender == _leases[leaseId].landlord || msg.sender == _leases[leaseId].tenant, "not a party");
        require(block.timestamp > _responseDeadline(leaseId), "window still open");
        _record(leaseId, "finalizeClaim");
        emit ClaimAccepted(leaseId, true);
        _close(leaseId, _leases[leaseId].claimAmount, _leases[leaseId].deposit - _leases[leaseId].claimAmount);
    }

    // ------------------------------------------------------------ views

    function leaseEvidence(uint256 leaseId)
        external
        view
        override
        returns (bytes32 leaseDoc, bytes32 moveIn, bytes32 moveOut, bytes32 claimEvidence)
    {
        return (
            _leases[leaseId].evidence[0],
            _leases[leaseId].evidence[1],
            _leases[leaseId].evidence[2],
            _leases[leaseId].evidence[3]
        );
    }

    /// Baseline only: CIDs are kept in storage.
    function cidOf(uint256 leaseId, uint8 kind) external view returns (string memory) {
        return _leases[leaseId].cids[kind];
    }

    function historyLength() external view returns (uint256) {
        return history.length;
    }

    function statusOf(uint256 leaseId) public view returns (Status) {
        if (_leases[leaseId].status == uint256(Status.Active) && block.timestamp >= _leases[leaseId].end) {
            return Status.Ended;
        }
        return Status(_leases[leaseId].status);
    }

    function getLease(uint256 leaseId) external view returns (LeaseView memory v) {
        v.landlord = _leases[leaseId].landlord;
        v.tenant = _leases[leaseId].tenant;
        v.deposit = _leases[leaseId].deposit;
        v.claimAmount = _leases[leaseId].claimAmount;
        v.start = _leases[leaseId].start;
        v.end = _leases[leaseId].end;
        v.status = statusOf(leaseId);
        if (v.status != Status.None && v.status != Status.Proposed && v.status != Status.Cancelled) {
            v.claimDeadline = _claimDeadline(leaseId);
        }
        if (_leases[leaseId].responseDeadline != 0) v.responseDeadline = _responseDeadline(leaseId);
        v.moveInByTenant = _leases[leaseId].moveInByTenant;
        v.moveInLocked = _leases[leaseId].moveInLocked;
        v.moveOutByTenant = _leases[leaseId].moveOutByTenant;
        v.moveOutLocked = _leases[leaseId].moveOutLocked;
    }

    function pausedTime() public view returns (uint256) {
        if (paused()) return _pausedTotal + (block.timestamp - _pausedAt);
        return _pausedTotal;
    }

    // ------------------------------------------------------------ internal

    function _claimDeadline(uint256 leaseId) private view returns (uint256) {
        return _leases[leaseId].end + claimWindow + (pausedTime() - _leases[leaseId].pauseMark);
    }

    function _responseDeadline(uint256 leaseId) private view returns (uint256) {
        return _leases[leaseId].responseDeadline + (pausedTime() - _leases[leaseId].pauseMark);
    }

    function _record(uint256 leaseId, string memory action) private {
        history.push(HistoryEntry(leaseId, msg.sender, action, block.timestamp));
    }

    function _close(uint256 leaseId, uint256 toLandlord, uint256 toTenant) private {
        _leases[leaseId].status = uint256(Status.Closed);
        emit LeaseClosed(leaseId, toLandlord, toTenant);
        vault.settle(leaseId, toLandlord, toTenant);
    }

    function _pause() internal override {
        super._pause();
        _pausedAt = block.timestamp;
    }

    function _unpause() internal override {
        _pausedTotal = _pausedTotal + (block.timestamp - _pausedAt);
        _pausedAt = 0;
        super._unpause();
    }
}
