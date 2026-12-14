/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite ask <file.ifc> "<question>"
 *
 * Natural language recipe engine for BIM queries.
 * Maps common questions to SDK operations via pattern matching.
 *
 * Examples:
 *   ifc-lite ask model.ifc "how many walls?"
 *   ifc-lite ask model.ifc "what is the window-wall ratio?"
 *   ifc-lite ask model.ifc "total floor area"
 *   ifc-lite ask model.ifc "list materials" --json
 *   ifc-lite ask model.ifc "tallest storey" --explain
 */

import { createHeadlessContext } from '../loader.js';
import { printJson, fatal, hasFlag } from '../output.js';
import { formatErrorMessage } from './cli-bim-types.js';
import { RECIPES, findMatchingRecipe } from './ask-recipes.js';

export { RECIPES };

export async function askCommand(args: string[]): Promise<void> {
  const jsonOutput = hasFlag(args, '--json');
  const explain = hasFlag(args, '--explain');

  // Parse positional args (skip flags)
  const positional: string[] = [];
  for (const arg of args) {
    if (arg.startsWith('-')) continue;
    positional.push(arg);
  }

  if (positional.length < 2) {
    fatal('Usage: ifc-lite ask <file.ifc> "<question>" [--json] [--explain]\n\nExamples:\n  ifc-lite ask model.ifc "how many walls?"\n  ifc-lite ask model.ifc "window-wall ratio"\n  ifc-lite ask model.ifc "list materials" --json\n  ifc-lite ask model.ifc "total floor area" --explain\n\nUse --explain to see which recipe was matched.');
  }

  const [filePath, ...questionParts] = positional;
  const question = questionParts.join(' ');

  const found = findMatchingRecipe(question);

  if (!found) {
    if (jsonOutput) {
      printJson({ error: 'No matching recipe', question, availableRecipes: RECIPES.map(r => r.name) });
    } else {
      process.stderr.write(`No recipe matched: "${question}"\n\n`);
      process.stderr.write('Available topics:\n');
      const grouped = new Map<string, string[]>();
      for (const r of RECIPES) {
        const category = r.name.split('-')[0];
        const list = grouped.get(category) ?? [];
        list.push(`  ${r.name}: ${r.description}`);
        grouped.set(category, list);
      }
      for (const [, items] of grouped) {
        for (const item of items) {
          process.stderr.write(item + '\n');
        }
      }
      process.stderr.write('\nTip: Try phrasing your question differently, or use "ifc-lite ask <file> --explain" to debug matching.\n');
    }
    process.exit(1);
  }

  const { recipe, match } = found;
  const { bim, store } = await createHeadlessContext(filePath);

  if (explain) {
    process.stderr.write(`Recipe: ${recipe.name}\n`);
    process.stderr.write(`Description: ${recipe.description}\n`);
    process.stderr.write(`Pattern matched: ${match?.[0] ?? question}\n\n`);
  }

  try {
    const result = recipe.execute(bim, store, match);

    if (jsonOutput) {
      printJson({
        recipe: recipe.name,
        question,
        ...result,
      });
    } else {
      process.stdout.write(result.answer + '\n');
    }
  } catch (err: unknown) {
    const message = formatErrorMessage(err);
    if (jsonOutput) {
      printJson({ error: message, recipe: recipe.name, question });
      // Match the non-JSON path's verdict: a build pipeline reading only the
      // exit code must not see success on a question that could not be
      // answered (same shape as the `ids --json` always-exit-0 defect).
      process.exitCode = 1;
    } else {
      fatal(`Recipe "${recipe.name}" failed: ${message}`);
    }
  }
}
