import itertools, random, json

dims = {
    "topic": ["refunds", "shipping", "account access", "billing"],
    "persona": ["angry customer", "non-native speaker", "terse power user", "confused beginner"],
    "difficulty": ["straightforward", "ambiguous", "multi-part", "out of scope"],
}

def sample_specs(n: int, seed: int = 0):
    rng = random.Random(seed)
    combos = list(itertools.product(*dims.values()))
    return [dict(zip(dims, c)) for c in rng.sample(combos, min(n, len(combos)))]

def gen_prompt(spec: dict) -> str:
    return (f"Write ONE realistic message a customer might send to support.\n"
            f"Topic: {spec['topic']}. Persona: {spec['persona']}. Difficulty: {spec['difficulty']}.\n"
            f"Return only the message text, no quotes or explanation.")

# for spec in sample_specs(60): text = call_llm(gen_prompt(spec)); store {"spec": spec, "input": text}
