#!/usr/bin/env bash
set -euo pipefail

# Uses the configured TARGET_REPO and can open a real PR on it. Run only against a
# target you control; this intentionally kills and resumes a live Lantern shift.
shift_id="${1:-demo-plug-$(date '+%Y%m%d-%H%M')}"
log="runs/${shift_id}.jsonl"
out="runs/${shift_id}.out"
command=(node src/shift.js --shift-id "$shift_id" --once --max-runs 2 --no-publish)
mkdir -p runs

start_shift() {
  setsid "${command[@]}" >"$out" 2>&1 &
  shift_pid=$!
}
wait_for_run() {
  local deadline=$((SECONDS + 600))
  while (( SECONDS < deadline )); do
    if [[ -f "$log" ]] && jq -e 'select(.event == "run" or (.event == "resume" and (.data.message // "" | contains(" at step=fix"))))' "$log" >/dev/null 2>&1; then return 0; fi
    if ! kill -0 "$shift_pid" 2>/dev/null; then
      echo "Shift exited before a run event; see $out" >&2
      return 1
    fi
    sleep 2
  done
  echo "Timed out waiting for a run event; see $out" >&2
  return 1
}

start_shift
wait_for_run
sleep 15
# Record the run-log boundary and completed fixes before terminating the whole group.
before_lines=$(wc -l < "$log")
finished_before=$(mktemp)
jq -r 'select(.event == "fix" and .fingerprint != null) | .fingerprint' "$log" | sort -u >"$finished_before"
kill -9 -- "-$shift_pid" || true
wait "$shift_pid" 2>/dev/null || true

echo 'Checkpoint files:'
find state/checkpoints -maxdepth 1 -type f -print 2>/dev/null | sort || true
start_shift
wait "$shift_pid" || { echo "Restart failed; see $out" >&2; rm -f "$finished_before"; exit 1; }

echo 'Shift log (IST):'
jq -r 'select(.event == "shift-start" or .event == "shift-resume" or .event == "skip" or .event == "run" or .event == "resume" or .event == "fix" or .event == "gate") | [.timestamp, .event, (.fingerprint // ""), (.data.message // "")] | @tsv' "$log" |
while IFS=$'\t' read -r timestamp event fingerprint message; do
  ist=$(date -d "$timestamp" '+%H:%M:%S' 2>/dev/null || printf '%s' "$timestamp")
  printf '%s IST  %s %s %s\n' "$ist" "$event" "$fingerprint" "$message"
done

if tail -n +$((before_lines + 1)) "$log" | jq -e 'select(.event == "resume" and (.data.message // "" | contains(" at step=")))' >/dev/null 2>&1; then
  resumed=true
else
  resumed=false
fi
reran_fingerprint=""
while IFS= read -r fingerprint; do
  [[ -z "$fingerprint" ]] && continue
  if tail -n +$((before_lines + 1)) "$log" | jq -e --arg fp "$fingerprint" 'select(.event == "run" and .fingerprint == $fp)' >/dev/null 2>&1; then
    reran_fingerprint="$fingerprint"
    break
  fi
done <"$finished_before"
rm -f "$finished_before"
if [[ "$resumed" == true && -z "$reran_fingerprint" ]]; then
  echo PASS
else
  echo FAIL
  [[ "$resumed" == true ]] || echo "no resume line after the kill" >&2
  [[ -z "$reran_fingerprint" ]] || echo "fingerprint $reran_fingerprint was run again" >&2
  exit 1
fi
