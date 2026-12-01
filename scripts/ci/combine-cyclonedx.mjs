import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cyclonedxSpecVersions = new Set(["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7"]);

function readBom(input) {
  const separator = input.indexOf("=");
  const label = separator > 0 ? input.slice(0, separator) : basename(input).replace(/\W+/gu, "-");
  const path = separator > 0 ? input.slice(separator + 1) : input;
  const bom = JSON.parse(readFileSync(path, "utf8"));
  if (bom.bomFormat !== "CycloneDX" || !cyclonedxSpecVersions.has(bom.specVersion)) {
    throw new Error(`${path} is not a CycloneDX JSON SBOM`);
  }
  return { bom, label };
}

function uniqueValues(values, key) {
  const result = new Map();
  for (const value of values) result.set(key(value), value);
  return [...result.values()];
}

function platformData({ bom, label }, image, version) {
  const rootRef = bom.metadata?.component?.["bom-ref"] ?? "image";
  const platformRef = `${label}:image`;
  const reference = (ref) => (ref === rootRef ? platformRef : `${label}:${ref}`);
  const components = (bom.components ?? []).map((component) => ({
    ...component,
    "bom-ref": reference(component["bom-ref"]),
    properties: [
      ...(component.properties ?? []),
      { name: "meltiply:image-platform", value: label },
    ],
  }));
  components.unshift({
    "bom-ref": platformRef,
    name: image,
    properties: [{ name: "meltiply:image-platform", value: label }],
    type: "container",
    version,
  });
  const dependencies = (bom.dependencies ?? []).map((dependency) => ({
    ...dependency,
    dependsOn: (dependency.dependsOn ?? []).map(reference),
    ref: reference(dependency.ref),
  }));
  return { components, dependencies, reference };
}

function mergeVulnerabilities(inputs) {
  const merged = new Map();
  for (const { bom, reference } of inputs) {
    for (const vulnerability of bom.vulnerabilities ?? []) {
      const key = vulnerability.id ?? vulnerability["bom-ref"] ?? JSON.stringify(vulnerability);
      const current = merged.get(key) ?? { ...vulnerability, affects: [] };
      const affects = vulnerability.affects ?? [];
      current.affects = uniqueValues(
        [
          ...current.affects,
          ...affects.map((affect) => ({ ...affect, ref: reference(affect.ref) })),
        ],
        (affect) => affect.ref,
      );
      merged.set(key, current);
    }
  }
  return [...merged.values()].sort((left, right) => (left.id ?? "").localeCompare(right.id ?? ""));
}

export function combineCycloneDx(inputs, { image, version }) {
  const platforms = inputs.map((input) => platformData(input, image, version));
  const rootRef = "meltiply:image-index";
  return {
    $schema: inputs[0]?.bom.$schema ?? "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    components: platforms.flatMap((platform) => platform.components),
    dependencies: [
      { dependsOn: inputs.map((input) => `${input.label}:image`).sort(), ref: rootRef },
      ...platforms.flatMap((platform) => platform.dependencies),
    ],
    metadata: {
      component: {
        "bom-ref": rootRef,
        name: image,
        type: "container",
        version,
      },
      timestamp: new Date().toISOString(),
      tools: inputs[0]?.bom.metadata?.tools,
    },
    serialNumber: `urn:uuid:${randomUUID()}`,
    specVersion: inputs[0]?.bom.specVersion ?? "1.6",
    version: 1,
    vulnerabilities: mergeVulnerabilities(
      platforms.map((platform, index) => ({
        bom: inputs[index].bom,
        reference: platform.reference,
      })),
    ),
  };
}

function argumentsToOptions(argv) {
  const options = { inputs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    if (["--image", "--version", "--output"].includes(argv[index])) {
      options[argv[index].slice(2)] = argv[index + 1];
      index += 1;
    } else if (!argv[index].startsWith("--")) {
      options.inputs.push(argv[index]);
    } else {
      throw new TypeError(
        "usage: combine-cyclonedx.mjs --image <image> --version <version> --output <file> <sbom>...",
      );
    }
  }
  if (!options.image || !options.version || !options.output || options.inputs.length === 0) {
    throw new TypeError(
      "usage: combine-cyclonedx.mjs --image <image> --version <version> --output <file> <sbom>...",
    );
  }
  return options;
}

function run(argv) {
  const options = argumentsToOptions(argv);
  const bom = combineCycloneDx(options.inputs.map(readBom), {
    image: options.image,
    version: options.version,
  });
  writeFileSync(resolve(options.output), `${JSON.stringify(bom, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    run(process.argv.slice(2));
  } catch (cause) {
    process.stderr.write(`${cause instanceof Error ? cause.message : "CycloneDX merge failed"}\n`);
    process.exitCode = 1;
  }
}
