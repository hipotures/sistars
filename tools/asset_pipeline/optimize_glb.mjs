#!/usr/bin/env node
/**
 * Post-processing & QA compiler for SI-Stars PBR .glb assets.
 * Runs gltf-transform (prune --keep-leaves, dedup, weld, resize, KTX2/WebP, meshopt)
 * and validates the final .glb with Khronos glTF-Validator (0 errors required).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import validator from 'gltf-validator';

const __dirname = dirname(fileURLToPath(import.meta.url));
const gltfTransformBin = join(__dirname, 'node_modules', '.bin', 'gltf-transform');

function hasBinary(cmd) {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function runGt(args) {
  execFileSync(gltfTransformBin, args, { stdio: 'inherit' });
}

async function main() {
  const [, , inputArg, outputArg, texSizeArg = '1024'] = process.argv;
  if (!inputArg || !outputArg) {
    console.error('Usage: node optimize_glb.mjs <input.glb> <output.glb> [texSize=1024]');
    process.exit(1);
  }

  const inputPath = resolve(inputArg);
  const outputPath = resolve(outputArg);
  const texSize = String(parseInt(texSizeArg, 10) || 1024);

  if (!existsSync(inputPath)) {
    console.error(`Input file not found: ${inputPath}`);
    process.exit(1);
  }

  mkdirSync(dirname(outputPath), { recursive: true });
  const workDir = join(tmpdir(), `sistars-glb-${Date.now()}-${process.pid}`);
  mkdirSync(workDir, { recursive: true });

  const s1 = join(workDir, '1_pruned.glb');
  const s2 = join(workDir, '2_dedup.glb');
  const s3 = join(workDir, '3_weld.glb');
  const s4 = join(workDir, '4_resized.glb');
  const s5 = join(workDir, '5_tex.glb');

  try {
    const inBytes = statSync(inputPath).size;
    console.log(`[optimize_glb] Input: ${inputPath} (${(inBytes / 1e6).toFixed(2)} MB)`);

    // 1. Prune (keeping empty leaf nodes for HP_* tech-tree hardpoints)
    runGt(['prune', inputPath, s1, '--keep-leaves']);
    runGt(['dedup', s1, s2]);
    runGt(['weld', s2, s3]);
    runGt(['resize', s3, s4, '--width', texSize, '--height', texSize]);

    // 2. Texture compression: KTX2 (UASTC + ETC1S) if toktx is installed, else WebP
    if (hasBinary('toktx')) {
      const s5a = join(workDir, '5a_uastc.glb');
      console.log('[optimize_glb] Using KTX2 (UASTC for Normal/ORM + ETC1S for BaseColor/Emissive)');
      runGt([
        'uastc', s4, s5a,
        '--slots', '{normalTexture,metallicRoughnessTexture,occlusionTexture}',
        '--level', '4', '--rdo', '1',
      ]);
      runGt([
        'etc1s', s5a, s5,
        '--slots', '{baseColorTexture,emissiveTexture}',
        '--quality', '190',
      ]);
    } else {
      console.log('[optimize_glb] toktx not installed; using WebP texture compression');
      runGt(['webp', s4, s5, '--quality', '88']);
    }

    // 3. Meshopt geometry compression (EXT_meshopt_compression)
    runGt(['meshopt', s5, outputPath, '--level', 'medium']);

    // 4. Khronos glTF-Validator QA gate (0 errors required)
    const buf = readFileSync(outputPath);
    const report = await validator.validateBytes(new Uint8Array(buf));
    const { numErrors, numWarnings, numInfos } = report.issues;
    const outBytes = statSync(outputPath).size;
    console.log(
      `[optimize_glb] Output: ${outputPath} (${(outBytes / 1e6).toFixed(2)} MB, ` +
      `${((1 - outBytes / inBytes) * 100).toFixed(1)}% smaller)`
    );
    console.log(
      `[glTF-Validator] errors=${numErrors} warnings=${numWarnings} infos=${numInfos}`
    );

    if (numErrors > 0) {
      for (const msg of report.issues.messages) {
        if (msg.severity === 0) console.error('  ERROR:', msg.code, msg.message, msg.pointer);
      }
      process.exit(2);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
