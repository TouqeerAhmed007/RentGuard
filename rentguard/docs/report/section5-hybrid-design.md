# 5. Hybrid on-chain / off-chain design

RentGuard keeps on-chain only what has to be enforced or proven: the deposit, the lease state and its deadlines, the parties' addresses, the claim and the ruling, and a 32-byte keccak256 hash of every document. Everything large or personal lives off-chain, in two real components.

**IPFS.** The lease PDF, inspection photos and damage evidence go to a local Kubo node, with Pinata as a backup pin. The browser computes the keccak256 of the exact bytes it uploads, and that hash goes to the contract. We never take the hash from the IPFS node. The CID is emitted in an `EvidenceAnchored` event instead of being stored, which is optimization O2. When anyone opens a file later, the frontend downloads it, hashes it again and shows **Verified** or **Tampered**. A CID from an event is only trusted if that event's hash equals the current on-chain hash, and CIDs are checked against a strict format before they go into a gateway URL.

The lease PDF holds names, CNIC numbers and the property address, so it is encrypted in the browser with AES-256-GCM before upload. The key is shared between landlord and tenant off-chain. We hash the ciphertext, so anyone can check integrity without being able to read the file.

**Event indexer.** A Node.js listener stores events in SQLite and serves "my leases", deadlines and dispute lists over REST. Every row can be rebuilt by replaying events from the deployment block, and the dispute handler is tested by replaying the same events twice. The indexer is never used for authorization or for any decision about money. If it is down, the frontend reads the contracts directly.

**Failure handling.**

| Failure | Handling |
|---|---|
| IPFS file unavailable | Two gateways tried in order. If both fail the UI shows *Unavailable*, not *Tampered*, and a party can upload their original copy to prove it matches the on-chain hash. |
| Evidence file swapped | Hash mismatch shows a red *Tampered* badge. |
| Evidence hash changed on-chain during a dispute | DisputeResolver saves a digest of all four evidence hashes when the dispute opens. `evidenceUnchanged()` returns false afterwards, and the arbiter panel shows a warning. |
| Indexer down or wrong | Direct contract reads. Money paths never touch it. |
| Huge or hostile file | Downloads stop at 25 MB, with a timeout per gateway. |

**Trade-offs.** Storing CIDs only in events makes the indexer or a log query necessary to locate a file. Hashing the ciphertext means a party who loses the key can still prove which file existed but can't read it. The arbiter is a trusted human: the system limits what an arbiter can do but can't judge evidence quality.
