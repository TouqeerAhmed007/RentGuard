// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Touqeer. Optimized version (O1 packing, O3 custom errors,
// O4 events instead of history arrays, O5 cached reads + immutable window).

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {IDisputeResolver} from "../shared/interfaces/IDisputeResolver.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";
import {ILeaseRegistry} from "../shared/interfaces/ILeaseRegistry.sol";

contract DisputeResolver is RentGuardRoles, IDisputeResolver {
    // slot 0: 20 + 5 + 1 bytes | slot 1: 20 + 12 | slot 2: 20 + 12 | slot 3: 32
    struct Dispute {
        address arbiter;
        uint40 deadline;
        DisputeStatus status;
        address landlord;
        uint96 deposit;
        address tenant;
        uint96 claimAmount;
        bytes32 evidenceDigest;
    }

    error DisputeExists();
    error InvalidParties();
    error InvalidAmount();
    error NotOpen();
    error NotAssignedArbiter();
    error ShareExceedsClaim();
    error ReassignNotAllowed();
    error NotAuthorized();
    error AlreadyArbiter();
    error NotArbiter();
    error AdminCannotArbitrate();
    error RegistryAlreadySet();
    error RegistryNotSet();
    error UseDedicatedFunction();
    error TooManyArbiters();

    /// Bounds the assignment loop so a compromised admin cannot make
    /// openDispute() run out of gas by registering thousands of arbiters.
    uint256 public constant MAX_ARBITERS = 32;

    IDepositVault public immutable vault;
    uint256 public immutable arbitrationWindow;
    ILeaseRegistry public registry;

    mapping(uint256 => Dispute) private _disputes;
    address[] private _arbiters;
    mapping(address => uint256) private _arbiterIndexPlusOne;
    uint256 private _nextArbiter;

    constructor(address admin, IDepositVault vault_, uint256 arbitrationWindow_) RentGuardRoles(admin) {
        if (address(vault_) == address(0)) revert ZeroAddress();
        if (arbitrationWindow_ == 0) revert InvalidAmount();
        vault = vault_;
        arbitrationWindow = arbitrationWindow_;
    }

    /// One-shot link to the registry. A compromised admin key cannot re-point
    /// it later or grant REGISTRY_CALLER_ROLE to anyone else (see grantRole).
    function setRegistry(ILeaseRegistry registry_) external onlyAdmin {
        if (address(registry) != address(0)) revert RegistryAlreadySet();
        if (address(registry_) == address(0)) revert ZeroAddress();
        registry = registry_;
        _grantRole(REGISTRY_CALLER_ROLE, address(registry_));
        emit RegistrySet(address(registry_));
    }

    // ------------------------------------------------------------ disputes

    function openDispute(uint256 leaseId, address landlord, address tenant, uint256 deposit, uint256 claimAmount)
        external
        onlyRole(REGISTRY_CALLER_ROLE)
    {
        Dispute storage d = _disputes[leaseId];
        if (d.status != DisputeStatus.None) revert DisputeExists();
        if (landlord == address(0) || tenant == address(0) || landlord == tenant) revert InvalidParties();
        if (deposit == 0 || deposit > type(uint96).max || claimAmount == 0 || claimAmount > deposit) {
            revert InvalidAmount();
        }

        bytes32 digest = _currentEvidenceDigest(leaseId);
        d.status = DisputeStatus.Open;
        d.landlord = landlord;
        d.deposit = uint96(deposit);
        d.tenant = tenant;
        d.claimAmount = uint96(claimAmount);
        d.evidenceDigest = digest;
        emit DisputeOpened(leaseId, landlord, tenant, deposit, claimAmount, digest);

        _assign(leaseId, d, landlord, tenant, address(0));
    }

    function resolve(uint256 leaseId, uint256 landlordShare) external whenNotPaused nonReentrant {
        Dispute storage d = _disputes[leaseId];
        if (d.status != DisputeStatus.Open) revert NotOpen();
        if (msg.sender != d.arbiter || !hasRole(ARBITER_ROLE, msg.sender)) revert NotAssignedArbiter();
        uint256 deposit = d.deposit;
        if (landlordShare > d.claimAmount) revert ShareExceedsClaim();
        uint256 tenantShare = deposit - landlordShare;

        d.status = DisputeStatus.Resolved; // effects before interactions
        emit DisputeResolved(leaseId, msg.sender, landlordShare, tenantShare);

        vault.settle(leaseId, landlordShare, tenantShare);
        registry.markResolved(leaseId, landlordShare, tenantShare);
    }

    /// Admin or either party may move a dispute to a new arbiter once the
    /// arbitration window has passed, or at any time if the current arbiter
    /// was removed or none was available. No one can choose the arbiter.
    function reassign(uint256 leaseId) external whenNotPaused {
        Dispute storage d = _disputes[leaseId];
        if (d.status != DisputeStatus.Open) revert NotOpen();
        address landlord = d.landlord;
        address tenant = d.tenant;
        if (msg.sender != landlord && msg.sender != tenant && !hasRole(ADMIN_ROLE, msg.sender)) {
            revert NotAuthorized();
        }
        address current = d.arbiter;
        bool stalled = current == address(0) || !hasRole(ARBITER_ROLE, current) || block.timestamp > d.deadline;
        if (!stalled) revert ReassignNotAllowed();
        _assign(leaseId, d, landlord, tenant, current);
    }

    // ------------------------------------------------------------ arbiters

    function registerArbiter(address arbiter) external onlyAdmin {
        if (arbiter == address(0)) revert ZeroAddress();
        if (hasRole(ADMIN_ROLE, arbiter) || hasRole(DEFAULT_ADMIN_ROLE, arbiter)) revert AdminCannotArbitrate();
        if (_arbiterIndexPlusOne[arbiter] != 0) revert AlreadyArbiter();
        if (_arbiters.length >= MAX_ARBITERS) revert TooManyArbiters();
        _arbiters.push(arbiter);
        _arbiterIndexPlusOne[arbiter] = _arbiters.length;
        _grantRole(ARBITER_ROLE, arbiter);
        emit ArbiterRegistered(arbiter);
    }

    function removeArbiter(address arbiter) external onlyAdmin {
        _removeArbiter(arbiter);
    }

    function _removeArbiter(address arbiter) private {
        uint256 idx = _arbiterIndexPlusOne[arbiter];
        if (idx == 0) revert NotArbiter();
        uint256 last = _arbiters.length;
        if (idx != last) {
            address moved = _arbiters[last - 1];
            _arbiters[idx - 1] = moved;
            _arbiterIndexPlusOne[moved] = idx;
        }
        _arbiters.pop();
        delete _arbiterIndexPlusOne[arbiter];
        _revokeRole(ARBITER_ROLE, arbiter);
        emit ArbiterRemoved(arbiter);
    }

    // ARBITER_ROLE and REGISTRY_CALLER_ROLE can only change through the
    // functions above, so the round-robin list and the role never drift apart.
    function grantRole(bytes32 role, address account) public override {
        if (role == ARBITER_ROLE || role == REGISTRY_CALLER_ROLE) revert UseDedicatedFunction();
        if ((role == ADMIN_ROLE || role == DEFAULT_ADMIN_ROLE) && hasRole(ARBITER_ROLE, account)) {
            revert AdminCannotArbitrate();
        }
        super.grantRole(role, account);
    }

    function revokeRole(bytes32 role, address account) public override {
        if (role == ARBITER_ROLE || role == REGISTRY_CALLER_ROLE) revert UseDedicatedFunction();
        super.revokeRole(role, account);
    }

    function renounceRole(bytes32 role, address callerConfirmation) public override {
        if (role == ARBITER_ROLE) {
            if (callerConfirmation != msg.sender) revert AccessControlBadConfirmation();
            _removeArbiter(msg.sender);
            return;
        }
        if (role == REGISTRY_CALLER_ROLE) revert UseDedicatedFunction();
        super.renounceRole(role, callerConfirmation);
    }

    // ------------------------------------------------------------ views

    function getDispute(uint256 leaseId) external view returns (DisputeView memory v) {
        Dispute storage d = _disputes[leaseId];
        v = DisputeView(d.landlord, d.tenant, d.arbiter, d.deposit, d.claimAmount, d.deadline, d.evidenceDigest, d.status);
    }

    function getArbiters() external view returns (address[] memory) {
        return _arbiters;
    }

    /// False if any evidence hash in the registry changed after the dispute
    /// was opened (scenario S5). The arbiter panel shows a warning when false.
    function evidenceUnchanged(uint256 leaseId) external view returns (bool) {
        Dispute storage d = _disputes[leaseId];
        if (d.status == DisputeStatus.None) revert NotOpen();
        return d.evidenceDigest == _currentEvidenceDigest(leaseId);
    }

    // ------------------------------------------------------------ internal

    function _currentEvidenceDigest(uint256 leaseId) private view returns (bytes32) {
        ILeaseRegistry reg = registry;
        if (address(reg) == address(0)) revert RegistryNotSet();
        (bytes32 a, bytes32 b, bytes32 c, bytes32 e) = reg.leaseEvidence(leaseId);
        return keccak256(abi.encode(a, b, c, e));
    }

    /// Round robin from the shared pointer, skipping both parties and the
    /// arbiter being replaced. Falls back to the current arbiter if it is the
    /// only eligible one; otherwise leaves the dispute unassigned.
    function _assign(uint256 leaseId, Dispute storage d, address landlord, address tenant, address exclude) private {
        uint256 n = _arbiters.length;
        uint256 start = _nextArbiter;
        address chosen;
        for (uint256 i; i < n; ) {
            uint256 idx = (start + i) % n;
            address a = _arbiters[idx];
            if (a != landlord && a != tenant && a != exclude) {
                chosen = a;
                _nextArbiter = idx + 1;
                break;
            }
            unchecked { ++i; }
        }
        if (chosen == address(0) && exclude != address(0) && hasRole(ARBITER_ROLE, exclude)) {
            chosen = exclude;
        }

        d.arbiter = chosen;
        if (chosen == address(0)) {
            d.deadline = 0;
            emit DisputeUnassigned(leaseId);
        } else {
            uint40 deadline = uint40(block.timestamp + arbitrationWindow);
            d.deadline = deadline;
            emit ArbiterAssigned(leaseId, chosen, deadline);
        }
    }
}
