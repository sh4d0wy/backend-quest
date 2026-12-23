---
question: "The booking service must ask an inventory service whether seats are free on every request, about 20,000 times a second at peak. Why gRPC and not REST for this hop? How do you handle deadlines, retries and load balancing when there are ten inventory instances and a new one starts?"
---

You will add an internal gRPC service for seat inventory. Read [gRPC](/chapters/grpc) first.

### What to build

Add `@grpc/grpc-js` and `@grpc/proto-loader`. Write `proto/inventory.proto` for a service `Inventory`:

- `GetSeatMap(ShowRequest) returns (SeatMap)`: unary. Returns every seat of a show and its status.
- `WatchSeats(ShowRequest) returns (stream SeatChange)`: server streaming. Sends a message each time a seat of the show changes status.

Rules:

- The gRPC server starts in the same Node process as the HTTP server, from its own file, on port `50051` (a setting, `GRPC_PORT`). It uses the same services and repositories.
- Create a small in-process event emitter. Booking changes (hold, confirm, cancel) emit a seat change, and `WatchSeats` forwards it. Keep the emitter, later tasks may reuse it.
- An unknown show returns the status code `NOT_FOUND`.
- The client in your tests sets a deadline. Add the setting `GRPC_SLOW_MS` (milliseconds the server waits before it answers, 0 by default) to make the server slow, so you can see a call end with `DEADLINE_EXCEEDED`. When the client gives up, the server must notice the cancelled call, stop, and log it.
- Field numbers in the proto file are final. Write in your notes how you would add a `category` field safely later.

### Done when

- [ ] A small Node client (or `grpcurl`) calls `GetSeatMap` for a seeded show and gets all seats.
- [ ] `WatchSeats` stays open. After you `POST /v1/bookings` for that show, the client prints a `SeatChange` for each seat held.
- [ ] `GetSeatMap` for an unknown show fails with `NOT_FOUND`, not a generic error.
- [ ] With `GRPC_SLOW_MS=1000` and a 200 ms deadline, the client sees `DEADLINE_EXCEEDED` and the server log shows that the call was cancelled.
