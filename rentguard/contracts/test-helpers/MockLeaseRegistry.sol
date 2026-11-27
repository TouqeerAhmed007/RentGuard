// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Test double for Kumail's LeaseRegistry: just the dispute hand-off,
// the markResolved callback and evidence hashes.
import {ILeaseRegistry} from "../shared/interfaces/ILeaseRegistry.sol";
import {IDisputeResolver} from "../shared/interfaces/IDisputeResolver.sol";

contract MockLeaseRegistry is ILeaseRegistry {
    IDisputeResolver public resolver;
    mapping(uint256 => bool) public disputed;
    mapping(uint256 => bool) public closed;
    mapping(uint256 => bytes32[4]) private _evidence;

    error NotResolver();
    error NotDisputed();

    function setResolver(IDisputeResolver r) external { resolver = r; }

    function setEvidence(uint256 leaseId, bytes32[4] calldata e) external { _evidence[leaseId] = e; }

    function anchorEvidence(uint256 leaseId, uint8 kind, bytes32 hash, string calldata cid) external {
        _evidence[leaseId][kind] = hash;
        emit EvidenceAnchored(leaseId, kind, hash, cid);
    }

    // Stands in for LeaseRegistry.disputeClaim() (called by the tenant there).
    function dispute(uint256 leaseId, address landlord, address tenant, uint256 deposit, uint256 claim) external {
        disputed[leaseId] = true;
        resolver.openDispute(leaseId, landlord, tenant, deposit, claim);
    }

    function markResolved(uint256 leaseId, uint256, uint256) external {
        if (msg.sender != address(resolver)) revert NotResolver();
        if (!disputed[leaseId] || closed[leaseId]) revert NotDisputed();
        closed[leaseId] = true;
    }

    function leaseEvidence(uint256 leaseId) external view returns (bytes32, bytes32, bytes32, bytes32) {
        bytes32[4] storage e = _evidence[leaseId];
        return (e[0], e[1], e[2], e[3]);
    }
}
