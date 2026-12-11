# GAT Sheets API

Edge Function: `sheets-api`

Google spreadsheet ID: `1Rn5AA5RiygPI3qNsCX0QMjDghoLk6nDMEMG9Jz8-3W8`

## Security

- Every request requires a valid Supabase user session.
- The user's profile must have `approval_status = approved`.
- `inspect` is restricted to approved administrators.
- Approved users can use `read`, `append`, and `update`.
- Google service-account credentials are stored only in Supabase Function Secrets under `GOOGLE_SERVICE_ACCOUNT_JSON`.
- Never place the Google service-account JSON, private key, or Supabase secret key in GitHub or frontend code.
- Update requests require the previous value for every edited field (`expected`) to detect stale edits.
- Successful updates are written to `public.sheet_audit_log`.

## Header rules

- The header row is row 1, read from column A through ZZ.
- Column positions are resolved from the current header names on every request.
- Header normalization trims whitespace, collapses repeated spaces, ignores accents, and compares case-insensitively.
- Duplicate normalized headers block reads/updates to avoid ambiguous field selection.
- Blank header columns are reported, not treated as named fields. When a header is later added in A, B, C, or anywhere else, it is automatically recognized.
- `__row_number` is informational only and must never be used as a persistent record identifier.
- `update` requires a caller-supplied identifying header/value pair that matches exactly one row. The API does not assume `CHAVE` is unique until the data demonstrates that.

## Request

Endpoint:

`POST https://cbeoocbavfbkcgeseitk.supabase.co/functions/v1/sheets-api`

Headers:

- `apikey: <Supabase publishable key>`
- `Authorization: Bearer <user access token>`
- `Content-Type: application/json`

### Inspect all tabs and headers (admin only)

```json
{ "action": "inspect" }
```

### Read a page of records

```json
{
  "action": "read",
  "sheet_name": "GAT",
  "start_row": 2,
  "page_size": 100
}
```

### Append a new record by header name

`record` keys must match current header names. The API requires a non-empty `CHAVE`, checks that it is not already present, and writes the values in the current physical order of the headers. Blank columns are preserved as blank. New rows are audited as `INSERT`.

```json
{
  "action": "append",
  "sheet_name": "GAT",
  "record": {
    "CHAVE": "unique-record-key",
    "EMPRESA": "Empresa exemplo",
    "CODIGO": "12345"
  }
}
```

### Update selected fields by header name

```json
{
  "action": "update",
  "sheet_name": "GAT",
  "match": { "header": "CHAVE", "value": "unique-record-key" },
  "expected": { "QTD": "old value" },
  "changes": { "QTD": 25 }
}
```

Updates must identify the record using the `CHAVE` header. The identifying field cannot be changed within the same update call. If the header/value pair finds zero rows, the API returns 404. If it finds more than one row, it returns 409 and performs no write. If an edited field no longer matches its `expected` value, the API returns 409 and performs no write.

## Current scope

Implemented: inspect, paginated read, aggregated `materials` read with dynamic rules from `regras/forms.json`, header-based append and update.

Not yet implemented: delete, add/rename sheet tabs, add/rename headers, UI for editing rows, and automated synchronization from another workbook.

## Materials calculation action

The `materials` action reads the current `GAT` headers and rows, then reads only the source columns referenced in `regras/forms.json`. It applies the declarative rules in memory and returns the original rows with calculated target fields. The results are not written back to Google Sheets.

Example:

```json
{ "action": "materials" }
```

The browser receives the complete result in one request. The function uses Google Sheets `values:batchGet` for grouped reads and caches the Google OAuth access token in a warm Edge Function instance.
