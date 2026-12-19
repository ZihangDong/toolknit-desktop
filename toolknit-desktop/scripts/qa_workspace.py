from pathlib import Path


def test_temp_dir():
    directory = Path(__file__).resolve().parents[1] / "tmp" / "test-runs"
    directory.mkdir(parents=True, exist_ok=True)
    return directory
