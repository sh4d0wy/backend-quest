import anthropic
from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
from anthropic.types.messages.batch_create_params import Request

client = anthropic.Anthropic()

reviews = {"r1": "Great product", "r2": "Broke after a day"}
batch = client.messages.batches.create(requests=[
    Request(
        custom_id=rid,
        params=MessageCreateParamsNonStreaming(
            model="claude-haiku-5-5",
            max_tokens=100,
            messages=[{"role": "user", "content": f"Sentiment (pos/neg) of: {text}"}],
        ),
    )
    for rid, text in reviews.items()
])

import time
while client.messages.batches.retrieve(batch.id).processing_status != "ended":
    time.sleep(30)

for item in client.messages.batches.results(batch.id):
    if item.result.type == "succeeded":                  # key by custom_id, order is not guaranteed
        print(item.custom_id, item.result.message.content[0].text)
    else:
        print(item.custom_id, item.result.type)           # errored, canceled, expired
