// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Noor. Deliberately straightforward baseline for gas comparison.
// Same behaviour, security checks and external interface as
// contracts/optimized/DepositVault.sol. Differences are gas only:
// separate uint256/address mappings (no packing), require strings,
// an on-chain withdrawal history array and repeated storage reads.

import {RentGuardRoles} from "../shared/RentGuardRoles.sol";
import {IDepositVault} from "../shared/interfaces/IDepositVault.sol";

contract DepositVault is RentGuardRoles, IDepositVault {
    struct Withdrawal {
        address account;
        uint256 amount;
        uint256 timestamp;
    }

    mapping(uint256 => uint256) public escrow;
    mapping(uint256 => address) public landlordOf;
    mapping(uint256 => address) public tenantOf;
    mapping(uint256 => bool) public locked;
    mapping(address => uint256) public credits;
    Withdrawal[] public withdrawals;

    bool public callersFrozen;

    event Locked(uint256 indexed leaseId, address indexed landlord, address indexed tenant, uint256 amount);
    event Settled(uint256 indexed leaseId, address indexed by, uint256 toLandlord, uint256 toTenant);
    event Withdrawn(address indexed account, uint256 amount);
    event CallerListFrozen(address indexed by);

    constructor(address admin) RentGuardRoles(admin) {}

    function lock(uint256 leaseId, address landlord, address tenant)
        external
        payable
        override
        onlyRole(REGISTRY_CALLER_ROLE)
        whenNotPaused
    {
        require(msg.value > 0 && msg.value <= type(uint96).max, "invalid amount");
        require(landlord != address(0) && tenant != address(0) && landlord != tenant, "invalid parties");
        require(!locked[leaseId], "already locked");

        locked[leaseId] = true;
        landlordOf[leaseId] = landlord;
        tenantOf[leaseId] = tenant;
        escrow[leaseId] = msg.value;
        emit Locked(leaseId, landlord, tenant, msg.value);
    }

    function settle(uint256 leaseId, uint256 toLandlord, uint256 toTenant)
        external
        override
        onlyRole(REGISTRY_CALLER_ROLE)
        nonReentrant
    {
        require(escrow[leaseId] > 0, "nothing escrowed");
        require(toLandlord + toTenant == escrow[leaseId], "bad split");

        escrow[leaseId] = 0;
        credits[landlordOf[leaseId]] = credits[landlordOf[leaseId]] + toLandlord;
        credits[tenantOf[leaseId]] = credits[tenantOf[leaseId]] + toTenant;
        emit Settled(leaseId, msg.sender, toLandlord, toTenant);
    }

    function withdraw() external override nonReentrant {
        require(credits[msg.sender] > 0, "nothing to withdraw");
        uint256 amount = credits[msg.sender];

        credits[msg.sender] = 0;
        withdrawals.push(Withdrawal(msg.sender, amount, block.timestamp));
        emit Withdrawn(msg.sender, amount);

        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
    }

    function balanceOf(address account) external view override returns (uint256) {
        return credits[account];
    }

    function escrowOf(uint256 leaseId) external view override returns (uint256) {
        return escrow[leaseId];
    }

    function partiesOf(uint256 leaseId) external view returns (address landlord, address tenant) {
        return (landlordOf[leaseId], tenantOf[leaseId]);
    }

    function withdrawalCount() external view returns (uint256) {
        return withdrawals.length;
    }

    function freezeCallers() external onlyAdmin {
        callersFrozen = true;
        emit CallerListFrozen(msg.sender);
    }

    function _grantRole(bytes32 role, address account) internal override returns (bool) {
        require(!(role == REGISTRY_CALLER_ROLE && callersFrozen), "callers frozen");
        return super._grantRole(role, account);
    }

    function _revokeRole(bytes32 role, address account) internal override returns (bool) {
        require(!(role == REGISTRY_CALLER_ROLE && callersFrozen), "callers frozen");
        return super._revokeRole(role, account);
    }
}
