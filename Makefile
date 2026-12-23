.PHONY: install validate seed test dev eval
install:
	python -m pip install -r requirements.txt
validate:
	python scripts/validate_dataset.py
seed:
	cd backend && python -m app.ingest.seed_cli
test:
	python scripts/validate_dataset.py
	cd backend && python -m pytest tests -q
dev:
	cd backend && python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
eval:
	python -m evals.run $(ARGS)
