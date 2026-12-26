"""Run independent storage reads side by side. Each read is one HTTPS round trip, so doing them one
after another is what makes list screens slow."""
import asyncio


async def gather_limited(coros, limit: int = 10) -> list:
    sem = asyncio.Semaphore(limit)

    async def run(c):
        async with sem:
            return await c

    return await asyncio.gather(*[run(c) for c in coros])
