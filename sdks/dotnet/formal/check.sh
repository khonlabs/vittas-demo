#!/usr/bin/env bash
# Proves the properties in the models, and writes down each state that they can be in for ModelTests.
# Needs Java 11 or newer. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")"

# The newest finished version. The file of 1.8.0 is a preview that changes with every commit, so its checksum never holds for long.
version=1.7.4
checksum=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
out=out
jar=$out/tla2tools.jar
mkdir -p $out
if ! echo "$checksum  $jar" | sha256sum --check --status 2>/dev/null; then
  curl -fsSL -o $jar "https://github.com/tlaplus/tlaplus/releases/download/v$version/tla2tools.jar"
  echo "$checksum  $jar" | sha256sum --check --quiet
fi

prove() { # <configuration> <model> [options]
  local name=$1 model=$2
  shift 2
  if java -XX:+UseParallelGC -jar $jar -metadir "$out/$name" -workers auto -config "$name.cfg" "$@" "$model.tla" > "$out/$name.log" 2>&1; then
    echo "$name: $(grep 'distinct states found, 0 states left' "$out/$name.log" | tail -1)"
  else
    cat "$out/$name.log"
    echo "$name: this does not hold"
    exit 1
  fi
}

prove Lane Lane -dump dot,actionlabels $out/Lane
prove StepsOfThree Steps -dump dot,actionlabels $out/StepsOfThree
prove Pipeline Pipeline
prove PipelineWithoutTimeouts Pipeline
prove Steps Steps
