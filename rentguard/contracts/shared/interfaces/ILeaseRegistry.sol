// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Agreed interface: only the parts DisputeResolver needs. OWNER: Kumail.
interface ILeaseRegistry {
    /// kind: 0 lease document, 1 move-in report, 2 move-out report, 3 claim evidence.
    /// The CID lives only in this event (O2); the hash is stored on-chain.
    event EvidenceAnchored(uint256 indexed leaseId, uint8 indexed kind, bytes32 hash, string cid);

    /// @dev Must revert unless msg.sender is the DisputeResolver and the lease
    ///      is Disputed. Moves the lease to Closed.
    function markResolved(uint256 leaseId, uint256 landlordShare, uint256 tenantShare) external;

    /// @dev Current evidence hashes (bytes32(0) when not uploaded).
    function leaseEvidence(uint256 leaseId)
        external
        view
        returns (bytes32 leaseDoc, bytes32 moveIn, bytes32 moveOut, bytes32 claimEvidence);
}
