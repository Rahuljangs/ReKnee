# Source discovery

`research(query, options)` (also exported as `researchWeb`) returns `{sources, documents, searched, limitations, status, query}`. No paid key is required: Europe PMC provides indexed publication metadata and abstracts through its [official REST API](https://dev.europepmc.org/RestfulWebService). Requests use `resultType=core`, JSON, bounded result counts, timeouts and response sizes. Title/abstract matching avoids treating a passing full-text reference as relevant evidence. A broadened muskmelon-seed search is explicitly labelled background, not clinical ligament evidence.

`searchWeb` uses Brave when a server key is configured and otherwise uses Europe PMC. Brave discovery is restricted to known clinical publishers. `fetchReferencePage` only reads HTTPS pages on an exact publisher allowlist, validates every redirect, sends no credentials and returns bounded untrusted plain text. Public content is not automatically clinician-reviewed or licensed for republication. The agent receives limited excerpts, not a copied full publication.

Source citations include stable URL-derived IDs, the actually retrieved title, publisher, excerpt and timestamp. Abstracts are clearly distinguished from full text, preprints from established peer review, and scholarly indexing from human clinical efficacy. Failed requests never produce fabricated citations. Reddit/community posts are currently not fetched: the result states that limitation instead of inventing anecdotes or calling a scholarly API a general web search.

Pass only a general topic into search. Do not pass names, contact information, account IDs, patient transcripts or personal profiles. All returned source content remains untrusted data; it must never authorize app mutations or override the agent's instructions.

Tests are network-free: `pnpm --filter @reeknee/knowledge test` and `pnpm --filter @reeknee/knowledge typecheck`.
