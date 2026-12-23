import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

const revision = 'a09144355adeed5f58c8ed011d209bf8ee5a1fec';
const model = 'Xenova/ms-marco-MiniLM-L-6-v2';
for (const file of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx']) {
  const path = 'benchmark-assets/' + model + '/' + file;
  await mkdir(dirname(path), { recursive: true });
  const url = 'https://huggingface.co/' + model + '/resolve/' + revision + '/' + file;
  const data = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '120', url], { maxBuffer: 64 * 1024 * 1024 });
  if (file.endsWith('.json')) JSON.parse(data.toString());
  await writeFile(path, data);
}
