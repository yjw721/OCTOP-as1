#!/usr/bin/env node
/**
 * 为 dashboard 产物生成预压缩旁文件（.br / .gz）。
 *
 * Octop 的静态资源服务（src/octop/api/app.py）在请求路径上不做压缩，而是
 * 协商客户端的 Accept-Encoding，直接回传构建期生成的 ``<file>.br`` /
 * ``<file>.gz`` 兄弟文件。官方发布镜像在流水线里做了这一步，本地自行
 * 构建的镜像若缺失，浏览器就会拿到未压缩的原始文件——一旦基镜像里残留
 * 旧版本的 ``index.html.br``，还会把旧首页压缩包发给用户。
 *
 * 可压缩后缀必须与 app.py 中的 ``_COMPRESSIBLE_SUFFIXES`` 保持一致。
 *
 * 用法: node precompress-dashboard.mjs <dashboard目录>
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, extname, relative } from "node:path";
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** 与 octop.api.app._COMPRESSIBLE_SUFFIXES 保持一致。 */
const COMPRESSIBLE_SUFFIXES = new Set([".js", ".mjs", ".css", ".html", ".svg", ".json"]);

/** 小于该体积的文件压缩收益有限，跳过以节省构建时间。 */
const MIN_SIZE = 1024;

const target = process.argv[2];
if (!target) {
  console.error("用法: node precompress-dashboard.mjs <dashboard目录>");
  process.exit(2);
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

let compressed = 0;
let skipped = 0;

for await (const file of walk(target)) {
  const ext = extname(file).toLowerCase();
  if (!COMPRESSIBLE_SUFFIXES.has(ext)) {
    continue;
  }
  const info = await stat(file);
  if (info.size < MIN_SIZE) {
    skipped += 1;
    continue;
  }
  const raw = await readFile(file);
  const [br, gz] = await Promise.all([
    brotliCompressAsync(raw, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    }),
    gzipAsync(raw, { level: 9 }),
  ]);
  await writeFile(`${file}.br`, br);
  await writeFile(`${file}.gz`, gz);
  compressed += 1;
}

console.log(
  `预压缩完成: ${compressed} 个文件生成 .br/.gz，${skipped} 个小文件跳过 (${relative(process.cwd(), target)})`,
);
