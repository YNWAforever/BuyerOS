# Rehearse the prospect-to-account crosswalk

The staff command reviews existing project prospects against commercial accounts on a disposable PostgreSQL copy. Run it from the API service directory. The signed-in reviewer sees the projects covered by their current workspace membership and business-unit grants. Every account shown must already have a link in one of those projects.

## Prepare the copy

1. Clone the populated local fixture into a database named `buyeros_test_crosswalk_<run>`. Keep the source for comparison. The integration rehearsal uses PostgreSQL `CREATE DATABASE … TEMPLATE …`.
2. Connect to the clone as its owner and run the [copy setup SQL](<prospect_crosswalk_copy.sql>). This creates a tenant-scoped history table and the correction trigger on the clone.
3. Set `BUYEROS_CROSSWALK_DATABASE_URL` to the clone’s loopback connection URL using the `buyeros_api` login. Set `BUYEROS_CROSSWALK_REVIEWER_TOKEN` to a reviewer or workspace administrator bearer token and configure the API’s usual token verifier for its issuer. The automated rehearsal uses a locally signed fixture token. Keep credentials in the environment.

## Review the manifest

```sh
python tools/prospect_crosswalk.py manifest --workspace <workspace-uuid> > manifest.json
```

The report counts each visible prospect once and includes its original project, buyer, revision, company, legal name, registry ID and domain when available.

| Status | Meaning | Review action |
|---|---|---|
| `already_linked` | The prospect has a current project link. | Keep its existing account and link IDs. |
| `candidate` | A visible account has the prospect’s exact company ID. | Check the evidence and select the association explicitly. |
| `ambiguous` | A different company on a visible account shares a name or domain. | Inspect the listed evidence, including possible parents and subsidiaries. Leave unresolved identities open. |
| `unmatched` | The visible account directory contains neither an exact identity nor a name or domain hint. | Retain the prospect for later review. |

## Apply selected rows

Create a JSON review file with a new batch UUID. Copy the fields below from each selected `candidate` and enter the review reason. Submitting the file with the reviewer’s token confirms those rows. A file accepts up to 100 distinct buyers.

```json
{
  "workspace_id": "<workspace-uuid>",
  "batch_id": "<batch-uuid>",
  "rows": [{
    "project_id": "<project-uuid>",
    "buyer_id": "<buyer-uuid>",
    "account_id": "<account-uuid>",
    "fingerprint": "<fingerprint from the manifest>",
    "reason": "Confirmed the registered entity and the existing account."
  }]
}
```

```sh
python tools/prospect_crosswalk.py apply --review reviewed.json > receipts.json
```

The tool rechecks current access, company identity, evidence and buyer revision. Each successful row commits its link, reviewer, evidence snapshot and audit event together. After an interruption, submit the same batch and decisions. A prior commit returns its link ID. A refused row includes its reason code. Use a fresh manifest to review changed evidence.

## Correct an association

Use the original batch, project, buyer, account and fingerprint. Add the exact `link_id` from the application receipt and replace `reason` with the correction rationale. Submit only the rows being withdrawn.

```sh
python tools/prospect_crosswalk.py reverse --review correction.json
```

The correction removes the batch’s project association and appends its own history entry. An opportunity or plan that depends on the link yields `LINK_IN_USE`. Rerun the manifest to reconcile the counts and retain both receipts. The source comparison and concurrency rehearsal are in the [PostgreSQL tests](<../tests/test_prospect_crosswalk_db.py>).
