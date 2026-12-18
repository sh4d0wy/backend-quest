# pytest-style regression gate
import json, pathlib, pytest

CASES = [json.loads(p.read_text()) for p in pathlib.Path("evals/cases").glob("*.json")]

@pytest.fixture(scope="session")
def results():
    return run_all(CASES)          # runs reviewer, returns scored results

def test_precision_floor(results):
    assert results.precision >= 0.80

def test_recall_floor(results):
    assert results.recall >= 0.55

def test_no_security_regression(results):
    assert results.by_category["security"].recall >= results.baseline["security"].recall - 0.05
