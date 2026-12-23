import { AutoModelForSequenceClassification, AutoTokenizer } from '@huggingface/transformers';
import { resolve } from 'node:path';

export const rerankerId = 'Xenova/ms-marco-MiniLM-L-6-v2';

// Experiment only. Keep the model outside the extension bundle.
export async function loadReranker() {
  const path = resolve('benchmark-assets', rerankerId);
  const tokenizer = await AutoTokenizer.from_pretrained(path, { local_files_only: true });
  const model = await AutoModelForSequenceClassification.from_pretrained(path, { local_files_only: true, dtype: 'q8' });
  return {
    dispose: () => model.dispose(),
    async rerank(query, results) {
      if (results.length < 2) return results;
      const candidates = results.slice(0, 20);
      const inputs = tokenizer(candidates.map(() => query), {
        text_pair: candidates.map(item => [item.course, item.title, item.path, item.snippet || item.contentText].filter(Boolean).join(' ').slice(0, 1200)),
        padding: true, truncation: true, max_length: 256,
      });
      const { logits } = await model(inputs);
      return candidates.map((item, i) => ({ item, score: logits.data[i] }))
        .sort((a, b) => b.score - a.score).map(row => row.item).concat(results.slice(20));
    },
  };
}
