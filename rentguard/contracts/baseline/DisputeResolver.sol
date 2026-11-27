// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Touqeer. Deliberately straightforward baseline for gas comparison.
// Same behaviour and external interface as contracts/optimized/DisputeResolver.sol.
// No packing, require strings, an on-chain ruling history array, a storage
// window and repeated storage reads.

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {IDisputeResolver} from "../shared/interfaces/IDisputeResolver.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";
import {ILeaseRegistry} from "../shared/interfaces/ILeaseRegistry.sol";

contract DisputeResolver is RentGuardRoles, IDisputeResolver {
    struct Dispute {
        address landlord;
        address tenant;
        address arbiter;
        uint256 deposit;
        uint256 claimAmount;
        uint256 deadline;
        bytes32 evidenceDigest;
        uint256 status;
    }

    struct Ruling {
        uint256 leaseId;
        address arbiter;
        uint256 landlordShare;
        uint256 tenantShare;
        uint256 timestamp;
    }

    IDepositVault public vault;
    uint256 public arbitrationWindow;
    ILeaseRegistry public registry;

    mapping(uint256 => Dispute) private _disputes;
    Ruling[] public rulingHistory;
    address[] private _arbiters;
    mapping(address => bool) private _isListed;
    uint256 private _nextArbiter;
    uint256 public constant MAX_ARBITERS = 32;

    constructor(address admin, IDepositVault vault_, uint256 arbitrationWindow_) RentGuardRoles(admin) {
        require(address(vault_) != address(0), "vault is zero");
        require(arbitrationWindow_ > 0, "window is zero");
        vault = vault_;
        arbitrationWindow = arbitrationWindow_;
    }

    function setRegistry(ILeaseRegistry registry_) external onlyAdmin {
        require(address(registry) == address(0), "registry already set");
        require(address(registry_) != address(0), "registry is zero");
        registry = registry_;
        _grantRole(REGISTRY_CALLER_ROLE, address(registry_));
        emit RegistrySet(address(registry_));
    }

    function openDispute(uint256 leaseId, address landlord, address tenant, uint256 deposit, uint256 claimAmount)
        external
        onlyRole(REGISTRY_CALLER_ROLE)
    {
        require(_disputes[leaseId].status == uint256(DisputeStatus.None), "dispute already exists");
        require(landlord != address(0) && tenant != address(0) && landlord != tenant, "invalid parties");
        require(deposit > 0 && deposit <= type(uint96).max, "invalid deposit");
        require(claimAmount > 0 && claimAmount <= deposit, "invalid claim");

        _disputes[leaseId].status = uint256(DisputeStatus.Open);
        _disputes[leaseId].landlord = landlord;
        _disputes[leaseId].tenant = tenant;
        _disputes[leaseId].deposit = deposit;
        _disputes[leaseId].claimAmount = claimAmount;
        _disputes[leaseId].evidenceDigest = _currentEvidenceDigest(leaseId);
        emit DisputeOpened(leaseId, landlord, tenant, deposit, claimAmount, _disputes[leaseId].evidenceDigest);

        _assign(leaseId, address(0));
    }

    function resolve(uint256 leaseId, uint256 landlordShare) external whenNotPaused nonReentrant {
        require(_disputes[leaseId].status == uint256(DisputeStatus.Open), "dispute not open");
        require(
            msg.sender == _disputes[leaseId].arbiter && hasRole(ARBITER_ROLE, msg.sender), "not assigned arbiter"
        );
        require(landlordShare <= _disputes[leaseId].claimAmount, "share exceeds claim");
        uint256 tenantShare = _disputes[leaseId].deposit - landlordShare;

        _disputes[leaseId].status = uint256(DisputeStatus.Resolved);
        rulingHistory.push(Ruling(leaseId, msg.sender, landlordShare, tenantShare, block.timestamp));
        emit DisputeResolved(leaseId, msg.sender, landlordShare, tenantShare);

        vault.settle(leaseId, landlordShare, tenantShare);
        registry.markResolved(leaseId, landlordShare, tenantShare);
    }

    function reassign(uint256 leaseId) external whenNotPaused {
        require(_disputes[leaseId].status == uint256(DisputeStatus.Open), "dispute not open");
        require(
            msg.sender == _disputes[leaseId].landlord || msg.sender == _disputes[leaseId].tenant
                || hasRole(ADMIN_ROLE, msg.sender),
            "not authorized"
        );
        require(
            _disputes[leaseId].arbiter == address(0) || !hasRole(ARBITER_ROLE, _disputes[leaseId].arbiter)
                || block.timestamp > _disputes[leaseId].deadline,
            "reassign not allowed"
        );
        _assign(leaseId, _disputes[leaseId].arbiter);
    }

    function registerArbiter(address arbiter) external onlyAdmin {
        require(arbiter != address(0), "arbiter is zero");
        require(!hasRole(ADMIN_ROLE, arbiter) && !hasRole(DEFAULT_ADMIN_ROLE, arbiter), "admin cannot arbitrate");
        require(!_isListed[arbiter], "already arbiter");
        require(_arbiters.length < MAX_ARBITERS, "too many arbiters");
        _arbiters.push(arbiter);
        _isListed[arbiter] = true;
        _grantRole(ARBITER_ROLE, arbiter);
        emit ArbiterRegistered(arbiter);
    }

    function removeArbiter(address arbiter) external onlyAdmin {
        _removeArbiter(arbiter);
    }

    function _removeArbiter(address arbiter) private {
        require(_isListed[arbiter], "not arbiter");
        for (uint256 i = 0; i < _arbiters.length; i++) {
            if (_arbiters[i] == arbiter) {
                _arbiters[i] = _arbiters[_arbiters.length - 1];
                _arbiters.pop();
                break;
            }
        }
        _isListed[arbiter] = false;
        _revokeRole(ARBITER_ROLE, arbiter);
        emit ArbiterRemoved(arbiter);
    }

    function grantRole(bytes32 role, address account) public override {
        require(role != ARBITER_ROLE && role != REGISTRY_CALLER_ROLE, "use dedicated function");
        require(
            !((role == ADMIN_ROLE || role == DEFAULT_ADMIN_ROLE) && hasRole(ARBITER_ROLE, account)),
            "admin cannot arbitrate"
        );
        super.grantRole(role, account);
    }

    function revokeRole(bytes32 role, address account) public override {
        require(role != ARBITER_ROLE && role != REGISTRY_CALLER_ROLE, "use dedicated function");
        super.revokeRole(role, account);
    }

    function renounceRole(bytes32 role, address callerConfirmation) public override {
        if (role == ARBITER_ROLE) {
            require(callerConfirmation == msg.sender, "bad confirmation");
            _removeArbiter(msg.sender);
            return;
        }
        require(role != REGISTRY_CALLER_ROLE, "use dedicated function");
        super.renounceRole(role, callerConfirmation);
    }

    function getDispute(uint256 leaseId) external view returns (DisputeView memory) {
        return DisputeView(
            _disputes[leaseId].landlord,
            _disputes[leaseId].tenant,
            _disputes[leaseId].arbiter,
            _disputes[leaseId].deposit,
            _disputes[leaseId].claimAmount,
            _disputes[leaseId].deadline,
            _disputes[leaseId].evidenceDigest,
            DisputeStatus(_disputes[leaseId].status)
        );
    }

    function getArbiters() external view returns (address[] memory) {
        return _arbiters;
    }

    function rulingCount() external view returns (uint256) {
        return rulingHistory.length;
    }

    function evidenceUnchanged(uint256 leaseId) external view returns (bool) {
        require(_disputes[leaseId].status != uint256(DisputeStatus.None), "dispute not open");
        return _disputes[leaseId].evidenceDigest == _currentEvidenceDigest(leaseId);
    }

    function _currentEvidenceDigest(uint256 leaseId) private view returns (bytes32) {
        require(address(registry) != address(0), "registry not set");
        (bytes32 a, bytes32 b, bytes32 c, bytes32 e) = registry.leaseEvidence(leaseId);
        return keccak256(abi.encode(a, b, c, e));
    }

    function _assign(uint256 leaseId, address exclude) private {
        address chosen = address(0);
        for (uint256 i = 0; i < _arbiters.length; i++) {
            uint256 idx = (_nextArbiter + i) % _arbiters.length;
            if (
                _arbiters[idx] != _disputes[leaseId].landlord && _arbiters[idx] != _disputes[leaseId].tenant
                    && _arbiters[idx] != exclude
            ) {
                chosen = _arbiters[idx];
                _nextArbiter = idx + 1;
                break;
            }
        }
        if (chosen == address(0) && exclude != address(0) && hasRole(ARBITER_ROLE, exclude)) {
            chosen = exclude;
        }

        _disputes[leaseId].arbiter = chosen;
        if (chosen == address(0)) {
            _disputes[leaseId].deadline = 0;
            emit DisputeUnassigned(leaseId);
        } else {
            _disputes[leaseId].deadline = block.timestamp + arbitrationWindow;
            emit ArbiterAssigned(leaseId, chosen, _disputes[leaseId].deadline);
        }
    }
}
