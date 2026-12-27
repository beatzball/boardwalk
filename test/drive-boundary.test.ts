import { readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import ts from 'typescript';

function violations(path: string, source: string): string[] {
  const bad: string[] = [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  function inspect(node: ts.Node) {
    if (path !== 'server/drive/verbs.ts') {
      if (ts.isStringLiteralLike(node)) {
        const value = node.text;
        if (
          /^--(expect-session|expect-turn|input-wait|approve|deny)$/.test(value) ||
          (!ts.isCaseClause(node.parent) && /\broost (send|answer|interrupt|close|spawn)\b/.test(value))
        )
          bad.push(path);
        if (
          ts.isArrayLiteralExpression(node.parent) &&
          node.parent.elements[0] === node &&
          /^(send|answer|interrupt|close|spawn)$/.test(value)
        )
          bad.push(path);
      }
      if (ts.isCallExpression(node) && node.expression.getText(file) === 'runVerb' && path !== 'server/drive/driver.ts')
        bad.push(path);
    }
    // Check each handler independently. A guard in its neighbour cannot help.
    if (path.endsWith('.server.ts') && ts.isPropertyAssignment(node) && node.name.getText(file) === 'handler') {
      const body = node.initializer.getText(file);
      const writes = path.startsWith('server/drive/') || /\bdrive\s*\(|\.ledger\.|\brunVerb\s*\(/.test(body);
      const gate =
        /if\s*\(\s*!canWrite\(\s*boardStore,\s*boardWrites,\s*sessionOf\(event\),[^)]*\)\s*\)\s*\{?\s*(?:throw|return)/.exec(
          body,
        );
      if (writes && (!gate || /\bdrive\s*\(|\.ledger\./.test(body.slice(0, gate.index)))) bad.push(path);
    }
    ts.forEachChild(node, inspect);
  }
  inspect(file);
  return bad;
}

it('keeps write verbs together and requires the write key on each writing action', () => {
  expect(violations('server/other.ts', "runChild(target.roost, ['send'])")).toHaveLength(1);
  expect(
    violations('server/bad.server.ts', 'export const reply = defineAction({handler: () => drive()})'),
  ).toHaveLength(1);
  const files = readdirSync('server', { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.ts'));
  expect(files.flatMap((p) => violations('server/' + p, readFileSync('server/' + p, 'utf8')))).toEqual([]);
});
