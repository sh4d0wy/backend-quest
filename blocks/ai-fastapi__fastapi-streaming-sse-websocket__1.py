from typing import Annotated
from fastapi import Header

@app.get("/events", response_class=EventSourceResponse)
async def events(last_event_id: Annotated[int | None, Header()] = None) -> AsyncIterable[ServerSentEvent]:
    start = 0 if last_event_id is None else last_event_id + 1
    async for i, item in replay_from(start):
        yield ServerSentEvent(data=item, id=str(i))
