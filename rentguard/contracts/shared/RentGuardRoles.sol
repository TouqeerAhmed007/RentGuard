// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Kumail. Drafted by Touqeer so DisputeResolver compiles against the
// agreed role names. Kumail: replace freely, but keep the role constants,
// pause()/unpause() and the constructor signature, or tell the team.

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

abstract contract RentGuardRoles is AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    bytes32 public constant REGISTRY_CALLER_ROLE = keccak256("REGISTRY_CALLER_ROLE");

    error ZeroAddress();

    constructor(address admin) {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _setRoleAdmin(ARBITER_ROLE, ADMIN_ROLE);
        _setRoleAdmin(REGISTRY_CALLER_ROLE, ADMIN_ROLE);
    }

    modifier onlyAdmin() {
        _checkRole(ADMIN_ROLE);
        _;
    }

    function pause() external onlyAdmin { _pause(); }
    function unpause() external onlyAdmin { _unpause(); }
}
