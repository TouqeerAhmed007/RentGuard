# RentGuard architecture (Touqeer)

## Inheritance and calls

```mermaid
classDiagram
  direction LR
  class AccessControl
  class Pausable
  class ReentrancyGuard
  class RentGuardRoles {
    <<abstract>>
    ADMIN_ROLE
    ARBITER_ROLE
    REGISTRY_CALLER_ROLE
    pause()
    unpause()
  }
  AccessControl <|-- RentGuardRoles
  Pausable <|-- RentGuardRoles
  ReentrancyGuard <|-- RentGuardRoles
  RentGuardRoles <|-- LeaseRegistry
  RentGuardRoles <|-- DepositVault
  RentGuardRoles <|-- DisputeResolver
  LeaseRegistry ..> DepositVault : lock / settle
  LeaseRegistry ..> DisputeResolver : openDispute
  DisputeResolver ..> DepositVault : settle
  DisputeResolver ..> LeaseRegistry : markResolved / leaseEvidence
```

## Components and trust boundaries

```mermaid
flowchart LR
  subgraph OFF["Off-chain: untrusted for funds"]
    UI["React DApp<br/>Vite + ethers v6"]
    MM["MetaMask<br/>keys never leave"]
    IPFS["IPFS (Kubo)<br/>+ Pinata backup pin"]
    IDX["Event indexer<br/>Node.js + SQLite"]
  end
  subgraph ON["On-chain: Hardhat / Sepolia"]
    REG[LeaseRegistry]
    VAULT[DepositVault]
    RES[DisputeResolver]
    LOG[(Event log)]
  end
  UI -- sign --> MM -- tx --> REG & RES
  UI -- upload / fetch, re-hash --> IPFS
  UI -- REST: my leases, deadlines --> IDX
  UI -. fallback direct reads .-> REG & RES
  REG & VAULT & RES -- emit --> LOG -- subscribe --> IDX
```

## Dispute flow

```mermaid
sequenceDiagram
  actor T as Tenant
  participant R as LeaseRegistry
  participant D as DisputeResolver
  participant V as DepositVault
  actor A as Arbiter
  T->>R: disputeClaim(leaseId)
  R->>D: openDispute(leaseId, landlord, tenant, deposit, claim)
  D->>R: leaseEvidence(leaseId)
  Note over D: snapshot evidence digest, round-robin arbiter<br/>(never a party), deadline = now + window
  A->>D: resolve(leaseId, landlordShare)
  Note over D: landlordShare <= claim, tenantShare = deposit - landlordShare<br/>status = Resolved before external calls
  D->>V: settle(leaseId, landlordShare, tenantShare)
  D->>R: markResolved(leaseId, ...)
  Note over T,A: If the window passes, either party or admin calls reassign().<br/>Nobody can choose the next arbiter.
```

## On-chain / off-chain data map

| Data | Where | Why |
|---|---|---|
| Deposit ETH, lease state, deadlines, claim, ruling | On-chain | Must be enforced without trust |
| Landlord, tenant, arbiter addresses | On-chain | Authorization |
| keccak256 of lease PDF, move-in, move-out, claim evidence | On-chain (bytes32) | Integrity proof with a block timestamp |
| Evidence digest at dispute start | On-chain (DisputeResolver) | Detects swaps during arbitration (S5) |
| CID of each file | Event `EvidenceAnchored` only | Saves storage (O2); indexer and UI read it from logs |
| Lease PDF, photos, evidence | IPFS, lease PDF AES-256-GCM encrypted | Size and privacy |
| Names, CNIC, phone, address | Inside the encrypted lease PDF only | Never on-chain |
| Decryption key | Shared off-chain between landlord and tenant | Never on IPFS or chain |
| Dashboards, dispute lists, arbiter lists | Indexer (SQLite) | Convenience; rebuilt by replaying events |
