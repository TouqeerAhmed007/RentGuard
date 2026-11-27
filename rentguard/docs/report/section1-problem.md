# 1. Problem and blockchain justification

*Author: Kumail*

## The problem

Security deposits are one of the most common causes of landlord–tenant conflict. The landlord holds the tenant's money for the whole lease, so at move-out the tenant has no leverage. A landlord can withhold the deposit without proof; a tenant can deny damage they caused. Move-in photos are easy to dispute because either side can claim they were taken later or edited. The amounts are usually too small to justify court, so in practice **whoever holds the money wins**.

## Why a blockchain fits this problem

| Need | What the chain provides | How RentGuard uses it |
|---|---|---|
| Neutral custody | Code-controlled escrow that neither party can override | The deposit sits in `DepositVault`. It leaves only through rules both parties accepted when the lease was proposed and funded. |
| Evidence nobody can back-date | Immutable data with a block timestamp | The keccak256 hash of the lease PDF, inspection reports and damage evidence is anchored on-chain. A file either matches its hash or it doesn't. |
| Deadlines nobody can stall | Time checks enforced in code | The claim, response and arbitration windows are enforced by the contracts. A silent party loses by timeout (S3) instead of freezing the money. |
| Auditable outcome | Public event log | Every proposal, payment, claim, dispute and ruling is an event. The full history of a lease can be rebuilt by anyone. |

**Why not an ordinary database?** Whoever runs the database (the landlord, an agency or a platform) can edit records or keep the money. The value of RentGuard comes specifically from removing that single trusted party. A conventional escrow service solves custody but reintroduces a middleman who must be trusted with both the money and the evidence.

**Where blockchain does not help, and what we did about it.** The chain cannot judge whether a scratch on the floor is "damage". That judgement stays with a human arbiter (section 7, S4), and the contracts limit what the arbiter can do: the arbiter can only split the escrowed deposit, never award the landlord more than was claimed, and cannot be a party to the lease.

## What stays off-chain

| Data | Where | Why |
|---|---|---|
| Names, CNIC, phone numbers, property address | Inside the lease PDF, AES-256-GCM encrypted in the browser, on IPFS | Privacy. The brief forbids sensitive personal data on-chain. |
| Lease PDF, inspection photos, damage evidence | IPFS (only a 32-byte hash on-chain) | Too large and too expensive for contract storage. |
| CIDs (where a file lives) | Only in the `EvidenceAnchored` event | Saves storage (optimization O2, section 6). |
| Dashboards, search, deadline lists | Event indexer (SQLite) | Speed and convenience. Rebuildable from events; never used for money decisions. |

What **is** on-chain is exactly what must be enforced or proven: the deposit, the lease state and its deadlines, the two parties' wallet addresses (needed for authorization), the claim amount, the ruling and the evidence hashes.
