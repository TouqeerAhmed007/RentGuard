// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// OWNER: Touqeer. LeaseRegistry.disputeClaim() calls openDispute().
interface IDisputeResolver {
    enum DisputeStatus { None, Open, Resolved }

    struct DisputeView {
        address landlord;
        address tenant;
        address arbiter;
        uint256 deposit;
        uint256 claimAmount;
        uint256 deadline;
        bytes32 evidenceDigest;
        DisputeStatus status;
    }

    event DisputeOpened(uint256 indexed leaseId, address indexed landlord, address indexed tenant, uint256 deposit, uint256 claimAmount, bytes32 evidenceDigest);
    event ArbiterAssigned(uint256 indexed leaseId, address indexed arbiter, uint256 deadline);
    event DisputeUnassigned(uint256 indexed leaseId);
    event DisputeResolved(uint256 indexed leaseId, address indexed arbiter, uint256 landlordShare, uint256 tenantShare);
    event ArbiterRegistered(address indexed arbiter);
    event ArbiterRemoved(address indexed arbiter);
    event RegistrySet(address indexed registry);

    function openDispute(uint256 leaseId, address landlord, address tenant, uint256 deposit, uint256 claimAmount) external;
    function resolve(uint256 leaseId, uint256 landlordShare) external;
    function reassign(uint256 leaseId) external;
    function registerArbiter(address arbiter) external;
    function removeArbiter(address arbiter) external;
    function getDispute(uint256 leaseId) external view returns (DisputeView memory);
    function getArbiters() external view returns (address[] memory);
    function evidenceUnchanged(uint256 leaseId) external view returns (bool);
}
