import asyncio
from openai import AsyncOpenAI
from ragas.llms import llm_factory
from ragas.metrics.collections import Faithfulness

async def main():
    llm = llm_factory("<judge-model-id>", client=AsyncOpenAI())
    scorer = Faithfulness(llm=llm)
    result = await scorer.ascore(
        user_input="When was the first Super Bowl?",
        response="The first Super Bowl was held on Jan 15, 1967.",
        retrieved_contexts=["The first AFL-NFL World Championship Game was played on January 15, 1967 ..."],
    )
    print(result.value)   # 0.0 to 1.0

asyncio.run(main())
