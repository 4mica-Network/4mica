// Just enough TOML for one key: `version` in the `[project]` table of a
// pyproject.toml or the `[package]` table of a Cargo.toml.

const VERSION = /^(version\s*=\s*")([^"]*)(".*)$/;

const tableLines = (text: string, section: string) => {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `[${section}]`);
  if (start === -1) throw new Error(`no [${section}] table`);
  let end = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
  if (end === -1) end = lines.length;
  const index = lines.findIndex(
    (line, i) => i > start && i < end && VERSION.test(line),
  );
  if (index === -1) throw new Error(`no version in [${section}]`);
  return { lines, index };
};

export const readVersion = (text: string, section: string): string => {
  const { lines, index } = tableLines(text, section);
  return (lines[index].match(VERSION) as RegExpMatchArray)[2];
};

export const writeVersion = (
  text: string,
  section: string,
  version: string,
): string => {
  const { lines, index } = tableLines(text, section);
  lines[index] = lines[index].replace(VERSION, `$1${version}$3`);
  return lines.join("\n");
};
