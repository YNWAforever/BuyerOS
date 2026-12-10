# Project search

`GET /v1/workspaces/{workspace_id}/projects/{project_id}/search?q=...` serves the admission-enabled Go TO Market OS shell. It uses the caller’s current workspace membership and project authorization. The query is trimmed and must contain 2–200 characters. The endpoint returns a private, non-cacheable response in the usual API envelope.

| Group | Matches | Result details |
|---|---|---|
| `prospect` | Company display name, legal name, domain, registry ID, or exact project buyer ID | `id`, `title`, `domain` |
| `document` | Offer filename or exact document ID among ready, retained documents | `id`, `title`, `revision`, `dated_at` |
| `discussion` | Title, message text, or exact discussion ID among discussions the caller owns or can read | `id`, `title`, `dated_at` |

The `data` object carries `workspace_id`, `project_id`, and `groups`. Each authorized group returns up to eight `items` and a `more` flag that indicates additional matches. Text matches are case-insensitive and treat wildcard characters literally. An identifier query compares the record ID directly. `dated_at` is the update timestamp.

Search returns display metadata and links through the existing record routes. The destination reads current access again. Offer document results open their current metadata in Documents and link to Offer editing for eligible operators. The destination passes `project_id` to `GET /v1/workspaces/{workspace_id}/offer-documents/{document_id}`. When supplied, that parameter restricts the lookup to a ready, retained document in the specified project. Search creates no buyer snapshot, discussion, provider job or output.
