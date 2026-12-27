import asyncio

from fastapi import Depends


async def require_user():
    await asyncio.sleep(0.002)


@app.get("/orders/{id}", dependencies=[Depends(require_user)])
async def find_order(id: int):
    await asyncio.sleep(0.02)
    return {"id": id}
