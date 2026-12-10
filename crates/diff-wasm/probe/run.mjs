import { compareFiles } from "./probe.mjs";

const results = document.querySelector("pre");
const mode = new URLSearchParams(location.search).get("run");

function append(value) {
  results.textContent += JSON.stringify(value) + "\n";
}

function report(result) {
  const { ranges, ...metrics } = result;
  return { ...metrics, hunks: ranges.length / 4 };
}

function file(name, value) {
  return new File([value], name);
}

async function smoke() {
  const before = file("before", "日\n終");
  const after = file("after", "新\n日\n終");
  const comparison = await compareFiles(before, after);
  if (String(comparison.ranges) !== "0,0,0,4") {
    throw new Error("The insertion did not match the expected byte range");
  }
  append({ case: "known-insertion", ranges: Array.from(comparison.ranges) });

  try {
    await compareFiles(file("bad", Uint8Array.of(255)), after);
    throw new Error("Invalid UTF-8 was accepted");
  } catch (error) {
    if (!String(error).includes("invalid UTF-8")) throw error;
  }
  append({ case: "invalid-utf8", status: "rejected" });

  const controller = new AbortController();
  try {
    await compareFiles(before, after, {
      signal: controller.signal,
      onStarted: () => controller.abort(),
    });
    throw new Error("Cancellation still returned a result");
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  }
  append({ case: "cancelled-worker", status: "cancelled" });
}

async function fetchOk(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Unable to read synthetic fixture ${url}`);
  return response;
}

async function loadFixture(entry, side) {
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(entry.name)) {
    throw new Error("Invalid synthetic fixture name");
  }
  const name = `${entry.name}-${side}.txt`;
  const blob = await (await fetchOk(`./fixtures/${name}`)).blob();
  const expected = entry[side];
  if (blob.size !== expected.bytes) {
    throw new Error(`Synthetic fixture has the wrong size: ${name}`);
  }
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== expected.sha256) {
    throw new Error(`Synthetic fixture hash does not match: ${name}`);
  }
  return file(name, blob);
}

async function benchmark() {
  const measurements = [];
  const manifest = await (await fetchOk("./fixtures/manifest.json")).json();
  for (const entry of manifest) {
    const files = await Promise.all(["before", "after"].map((side) => loadFixture(entry, side)));

    for (const run of ["first", "repeat"]) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const result = await compareFiles(...files, { signal: controller.signal });
        const record = { case: entry.name, run, ...report(result), inputs: [entry.before, entry.after] };
        measurements.push(record);
        append(record);
      } catch (error) {
        const record = {
          case: entry.name, run,
          status: error.name === "AbortError" ? "deadline_exceeded" : "failed",
          message: String(error),
        };
        measurements.push(record);
        append(record);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const summary = Object.fromEntries(measurements.map(({ case: name, run, status, computeMs }) => [
    name + "/" + run,
    computeMs === undefined ? status : status + " (" + Math.round(computeMs) + " ms)",
  ]));
  results.textContent = Object.entries(summary).map(([name, measurement]) => name + " " + measurement).join("\n")
    + "\n\n" + results.textContent;
}

if (mode === "smoke" || mode === "benchmark") {
  append({ userAgent: navigator.userAgent, mode, browserTotalMemory: "not measured" });
  try {
    if (mode === "smoke") await smoke();
    else await benchmark();
    append({ suite: "finished" });
  } catch (error) {
    append({ suite: "failed", message: String(error) });
  }
}
