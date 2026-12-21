---
question: "Partner theatres integrate with our API from outside. How do you keep the spec, the docs, the SDKs and the running code in sync? How do you catch a breaking change before release? Do you write the spec first or generate it from code, and why?"
---

You will write the contract for the API. Read [API Documentation (OpenAPI)](/chapters/api-documentation-openapi) first.

### What to build

Write `openapi.yaml` (OpenAPI 3.1) for at least these operations:

- `GET /v1/events`, with `category`, `limit` and `cursor`.
- `POST /v1/events`.
- `POST /v1/bookings`, with the `Idempotency-Key` header.
- `GET /v1/bookings/{id}`.

Give every operation an `operationId` and a `summary`. There is no authentication yet, so declare `security: []`. Without it the linter reports an error. For them describe:

- Reusable schemas under `components`: `Event`, `Booking`, `Problem` (the error shape) and the pagination wrapper.
- Every status code the code can return, including `400`, `404`, `409`, `422` and `429`, with the `Retry-After` header on `429`.
- At least one example for each request and response.

Then connect it to the code:

- Serve the file at `GET /openapi.yaml`.
- Add a script `npm run check:spec` that sends real requests to the running server and checks each response body against its schema in the file. Use `ajv` or a similar package.
- Make the script exit with a non zero code on a mismatch.

### Done when

- [ ] `npx @redocly/cli lint openapi.yaml` reports no errors. Warnings, such as a missing license, are fine.
- [ ] `curl localhost:3000/openapi.yaml` returns the file.
- [ ] `npm run check:spec` passes against the running server.
- [ ] Rename a response field in the code on purpose. `npm run check:spec` fails and says which operation does not match.
