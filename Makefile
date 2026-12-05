# The audit recipe uses bash arrays and a here-string; /bin/sh has neither.
SHELL := /bin/bash

.PHONY: audit

# Run the full verification chain in parallel and replay output in order:
#   1. `bin/orly verify`: registry, standards catalogue, root render, pack copies.
#   2. Typecheck and the unit tests.
# The fan-out lives here because macOS ships GNU make 3.81 without --output-sync.
# `%` separates the steps, so no step command may contain one.
AUDIT_STEPS := bin/orly verify%bun run typecheck && bun test src

audit:
	@set -uo pipefail; \
	IFS='%' read -r -a steps <<< "$(AUDIT_STEPS)"; \
	logs="$$(mktemp -d)"; pids=(); \
	trap 'rm -rf "$$logs"' EXIT; \
	for i in "$${!steps[@]}"; do \
	  ( eval "$${steps[$$i]}" ) > "$$logs/$$i.log" 2>&1 & \
	  pids+=("$$!"); \
	done; \
	rc=0; failed=(); \
	for i in "$${!pids[@]}"; do \
	  if ! wait "$${pids[$$i]}"; then rc=1; failed+=("$${steps[$$i]}"); fi; \
	done; \
	for i in "$${!steps[@]}"; do \
	  printf '\n\033[1m--- %s\033[0m\n' "$${steps[$$i]}"; \
	  cat "$$logs/$$i.log"; \
	done; \
	if [ "$$rc" -ne 0 ]; then \
	  printf '\n\033[31maudit FAILED:\033[0m\n'; \
	  for f in "$${failed[@]}"; do printf '  %s\n' "$$f"; done; \
	fi; \
	exit $$rc
