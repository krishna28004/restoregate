# RestoreGate product strategy

RestoreGate helps Windows users check whether their backup holds the exact files they are about to remove, then recover files if something goes wrong. Start with developers, photographers and other people who clean up project folders while keeping copies on removable storage. They can bring their own drive and evaluate the result locally.

## Alternatives and demand

| Existing choice | Strength | Opportunity for RestoreGate |
| --- | --- | --- |
| [Windows File Recovery](https://support.microsoft.com/en-us/windows/experience/backup-recovery/windows-file-recovery) | Microsoft scan modes for NTFS, FAT and exFAT, with file filters and a separate destination. | Explain which recovery path applies and check file versions before cleanup. Continue using Microsoft's scan engine. |
| [Recuva](https://support.ccleaner.com/articles/en_US/Master_Article/using-recuva-s-advanced-mode) and [PhotoRec](https://www.cgsecurity.org/testdisk_doc/photorec.html) | GUI filtering and previews in Recuva, signature recovery in PhotoRec. PhotoRec can recover from a damaged filesystem, often without original names. | Rank existing copies before a disk scan and describe exactly what evidence a recovered item has. |
| [File History](https://support.microsoft.com/en-us/windows/experience/backup-recovery/backup-and-restore-with-file-history) and [OneDrive](https://support.microsoft.com/en-gb/onedrive/restore-your-onedrive-files?nochrome=true) | Previous file versions and familiar Windows restore paths. | Check an exact folder of files against a chosen backup copy before a user cleans up the folder. |
| [restic](https://restic.readthedocs.io/en/stable/045_working_with_repos.html) and [Kopia](https://kopia.io/docs/advanced/consistency/) | Mature snapshots and content verification. restic verifies restored files and Kopia can read and decode all selected data. | The workflow gap is comparison of live candidates with a chosen saved version, together with readable per-file reasons in a Windows UI. |
| [restic-drill](https://github.com/iacosta3994/restic-drill) | Actually restores sample files and checks SHA-256. | Show whether every examined cleanup candidate has an exact copy and make the limits of sampling explicit in future drills. |

Primary documentation and TinyFish search results support that recovery and checking backups are established tasks. No defensible Windows desktop rate for accidental deletion emerged from the reviewed material. [Backblaze drive data](https://www.backblaze.com/cloud-storage/resources/hard-drive-test-data) measures hardware reliability in its own data centers and cannot estimate user deletion frequency or RestoreGate adoption.

The initial reason to choose RestoreGate is the ability to see which files have a readable, byte-for-byte copy before removing a local folder. Repeat use depends on whether users regularly archive or clean up project folders. Validate with five first-time Windows users, each bringing a disposable folder and an existing backup. Measure completion within five minutes, correct understanding of unmatched files, and voluntary repeat usage at a second cleanup. These are pilot targets.

A general AI assistant can explain recovery steps. A local scanner has to enumerate the actual files, compare exact byte streams, preserve the source, and handle interruptions or missing media. Deterministic hashing and clear outcomes are sufficient for this workflow. AI is deferred until it can beat a simpler technique on a measured task.

For senior engineers, the interesting parts are the filesystem trust boundary, backward-compatible manifests, interruption handling, and benchmarking after pooling large buffers. For a recruiter, the most direct demo is a folder containing an unchanged file, a same-size edit, an unsaved file, and corrupted backup data. One screen explains why only the first file has a verified copy.

## Scored opportunities

Score order is **originality, usefulness, technical depth, competitive differentiation, feasibility, recruiter appeal, demonstrability**. Each score is from 0 to 10. Weighted total uses 15%, 25%, 15%, 15%, 10%, 10%, and 10% respectively. Scores are engineering judgments to revisit after the pilot.

| Rank | Opportunity | Scores in order | Weighted |
| --- | --- | --- | --- |
| 1 | Exact cleanup coverage | 9 / 10 / 8 / 9 / 9 / 9 / 10 | 9.20 |
| 2 | Verified restore drill | 8 / 9 / 9 / 8 / 8 / 9 / 10 | 8.70 |
| 3 | Physical drive independence | 8 / 9 / 9 / 8 / 7 / 8 / 9 | 8.40 |
| 4 | Recovery evidence per file | 7 / 9 / 8 / 8 / 8 / 8 / 9 | 8.20 |
| 5 | Read-only incident triage | 7 / 9 / 7 / 8 / 8 / 8 / 10 | 8.15 |
| 6 | Media disconnect and failure lab | 7 / 8 / 9 / 8 / 8 / 9 / 8 | 8.10 |
| 7 | Version timeline and selective restore | 6 / 9 / 8 / 6 / 8 / 8 / 9 | 7.75 |
| 8 | Portable recovery receipts | 7 / 8 / 8 / 7 / 8 / 8 / 8 | 7.70 |
| 9 | External backup adapters | 6 / 8 / 8 / 7 / 7 / 8 / 8 | 7.45 |
| 10 | Limited-bandwidth verification | 6 / 7 / 9 / 6 / 7 / 8 / 8 | 7.20 |

### 1. Exact cleanup coverage · Flagship

An old backup can contain the same name and an older version. Compare local candidates by relative path, byte count and SHA-256, then independently read and hash the saved copy. Show exact matches, missing entries, different versions and unreadable data. restic and Kopia verify stored data, while this flow starts from current cleanup candidates. The WPF view uses a cancellable core service and the existing v1 manifest. Difficulty is medium. Results apply at check time and unreadable subtrees can prevent completion. Success is zero false matches across known test mutations. Interview value is the ability to explain deterministic evidence and filesystem races.

### 2. Verified restore drill · Complement

A readable snapshot alone leaves destination permissions and path limits untested. Copy a selected subset into a fresh user-selected folder and independently reread destination bytes. restic and restic-drill already verify restores. Tie the drill to files selected in the coverage view and label the tested scope. Reuse safe staging and the manifest, then attach independent destination evidence. Difficulty is medium. A drill consumes space and samples should never imply complete coverage. Success is detection of an output read or checksum failure and no changes to source files. Interview value is end-to-end verification and fault handling.

### 3. Physical drive independence · Complement

Two drive letters can point to partitions on one disk, leaving both copies exposed to a disk failure. Use Windows volume mappings and disk extents to classify known shared media, separable media, and unknown topology. WinFR checks destination separation and File History recommends a separate device. Explain physical dependencies next to verified matches. Difficulty is high for pooled, virtual and mapped storage. Opaque topology must show unknown. Success is correct classification of dual partitions, external media, and unresolvable mappings in a hardware matrix. Interview value is Windows storage internals and honest uncertainty.

### 4. Recovery evidence per file · Complement

A recovered filename provides little evidence that its bytes are usable. Offer explicit observations for identified format, successful decode, and known-hash match. Recuva previews files and PhotoRec validates signatures. Combine actual evidence with the selected restore source and preserve uncertainty when an original hash is unavailable. Use bounded format-specific validators for a small list of commonly recovered types. Difficulty is high and file decoders bring input risk. Success is deterministic classification of known-good files and truncated fixtures. Interview value is safe untrusted input handling and evidence design.

### 5. Read-only incident triage

Users often start a slow disk scan before checking available copies. Guide users through the Recycle Bin, known backups, File History or OneDrive guidance, then WinFR. Recuva and WinFR focus on scans and Microsoft documents separate recovery paths. Provide one user-driven state machine with known and unknown source status. Difficulty is medium. Cloud and File History sources may be unavailable to inspect and should link to their native flows. Success is fewer unnecessary disk scans and correct route selection across scripted scenarios. Interview value is navigation designed around real constraints.

### 6. Media disconnect and failure lab

Recovery code may behave differently when a drive disappears during a write. Build fixtures for full disks, cancellation, sharing violations and disconnects using virtual or disposable volumes, with known byte hashes. Mature backup engines document failure handling. Publish a reproducible Windows test matrix and confidence boundaries for the UI. Difficulty is medium to high due to hardware and privilege. Success is zero published partial outputs and precise error outcomes in the matrix. Interview value is systems QA and repeatable experiments.

### 7. Version timeline and selective restore

Users may want one previous version from a large snapshot. Build a read-only view comparing relative paths across opened manifests, with opt-in recovery of chosen versions. File History and both backup engines already support previous versions. Attach exact verification status to each recovered selection. Difficulty is medium. Many manifests can be large and path identity must stay stable. Success is selecting and restoring one version without reading unrelated file data. Interview value is scalable indexing and backward-compatible restore.

### 8. Portable recovery receipts

Users forget what and when they verified. Export a versioned local report with the snapshot identifier, timestamp, aggregate results and optional redacted paths. Some restore-drill tooling already produces reports. Bind each status to a specific verified file version and show exactly what was checked. Difficulty is medium. Filenames and hashes can reveal sensitive details. Success is a schema round trip and an export option that includes no private paths. Interview value is privacy, typed evidence and schema evolution.

### 9. External backup adapters

People with mature backups should be able to verify them without making another copy. Define a provider interface for listing and reading a point-in-time snapshot. restic and Kopia already offer exports and restores. Initially integrate one CLI with explicit version support, restricted arguments, and fresh output folders. Difficulty is medium to high. Credentials and provider processes require clear ownership. Success is running the same fixture suite against local and external-backed snapshots. Interview value is interoperability and failure isolation.

### 10. Limited-bandwidth verification

Reading terabytes from USB can be too slow for a quick check. Offer reproducible sampling for health reviews, then exact checks for files selected for cleanup. restic already supports subset reads and Kopia can sample by percent. Persist sample scope, seed and skipped bytes so no sampled file status is misrepresented. Difficulty is high once users need prioritization and scheduling. Success is bounded I/O and no unexamined file labeled verified. Interview value is performance measurement and probabilistic scope.

Rejected ideas include AI recovery probabilities, a chatbot as the primary interface, and a replacement raw scanner as the next milestone. The first two lack dependable evidence and the third would divert effort away from validating the safer workflow. Rankings favor features that explain a real decision or test an actual restore.
