from fastapi import WebSocket, WebSocketDisconnect

@app.websocket("/ws/chat")
async def ws_chat(ws: WebSocket):
    await ws.accept()
    try:
        while True:
            msg = await ws.receive_json()                # client -> server
            async for token in llm_tokens(msg["text"]):
                await ws.send_json({"delta": token})     # server -> client
            await ws.send_json({"done": True})
    except WebSocketDisconnect:
        pass                                             # client left; clean up
