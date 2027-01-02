#!/usr/bin/env bash
# Proves the properties in the models, and writes down each state that they can be in for ModelTests.
# Needs Java 11 or newer. Takes about a minute.
set -euo pipefail
cd "$(dirname "$0")"

# ModelTests needs the numbers of each step, which only the preview of TLA+ 1.8 writes down. Its file changes with every commit there,
# so this one comes from a commit of its extension for VS Code, where it stays as it is.
commit=459623528acb7434ba22a38b56bbcd3cefc22af8
checksum=c953c663948041f6b198935952233aacc09bef81784c929acb26eae07bedc72c
out=out
jar=$out/tla2tools.jar
mkdir -p $out
if ! echo "$checksum  $jar" | sha256sum --check --status 2>/dev/null; then
  curl -fsSL -o $jar "https://raw.githubusercontent.com/tlaplus/vscode-tlaplus/$commit/tools/tla2tools.jar"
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
