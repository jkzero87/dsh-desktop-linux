/**
 * `micromark-extension-math` with Pandoc's rule for single-dollar inline math,
 * so currency such as "$10,4 billones ... $9,5 billones" stays text.
 *
 * Pandoc (`tex_math_dollars`): "the opening $ must have a non-space character
 * immediately to its right, while the closing $ must have a non-space character
 * immediately to its left, and must not be followed immediately by a digit."
 * The upstream extension only offers `singleDollarTextMath` on or off, so this
 * wraps its text construct with a lookahead that applies the rule to the same
 * closing `$` the upstream tokenizer would pick (the next run of exactly one
 * `$`). When the rule fails the `$` is plain text and the parse moves on, as
 * with any unmatched opener. Runs of two or more dollars, `$$` blocks and the
 * TeX delimiters of `mathCompatibility` are untouched.
 */

import { math } from 'micromark-extension-math'
import { asciiDigit, markdownLineEndingOrSpace } from 'micromark-util-character'
import { codes, types } from 'micromark-util-symbol'
import type { Code, Construct, Extension, State, Tokenizer } from 'micromark-util-types'

/** A line ending, a space, a tab or the end of input: no non-space character there. */
function blank(code: Code): boolean {
  return code === codes.eof || markdownLineEndingOrSpace(code)
}

const tokenizePandocDollar: Tokenizer = function (effects, ok, nok) {
  let before: Code = codes.eof
  return start

  function start(code: Code): State | undefined {
    /* v8 ignore next -- the text construct is dispatched only for a dollar. */
    if (code !== codes.dollarSign) return nok(code)
    effects.enter(types.chunkString)
    effects.consume(code)
    return afterOpen
  }

  function afterOpen(code: Code): State | undefined {
    // `$$...$$` inline: not Pandoc's single-dollar case, leave it to upstream.
    if (code === codes.dollarSign) return pass(code)
    // The opening `$` needs a non-space character right after it.
    if (blank(code)) return fail(code)
    return inside(code)
  }

  function inside(code: Code): State | undefined {
    if (code === codes.eof) return fail(code)
    if (code === codes.dollarSign) {
      const left = before
      effects.consume(code)
      return (next: Code) => closingRun(next, left, 1)
    }
    before = code
    effects.consume(code)
    return inside
  }

  function closingRun(code: Code, left: Code, size: number): State | undefined {
    if (code === codes.dollarSign) {
      effects.consume(code)
      return (next: Code) => closingRun(next, left, size + 1)
    }
    // A longer run is data to upstream too: keep looking for a single `$`.
    if (size !== 1) {
      before = codes.dollarSign
      return inside(code)
    }
    // The closing `$` needs a non-space character before it and no digit after it.
    return !blank(left) && !asciiDigit(code) ? pass(code) : fail(code)
  }

  function pass(code: Code): State | undefined {
    effects.exit(types.chunkString)
    return ok(code)
  }

  function fail(code: Code): State | undefined {
    effects.exit(types.chunkString)
    return nok(code)
  }
}

const pandocDollar: Construct = { partial: true, tokenize: tokenizePandocDollar }

/**
 * Guard a math text construct with the Pandoc dollar rule: the construct runs
 * only where the lookahead accepts the `$` it starts on.
 * @param construct - Upstream `mathText` construct.
 * @returns The guarded construct, same name, `previous` and resolver.
 */
function guard(construct: Construct): Construct {
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const inner = construct.tokenize.call(this, effects, ok, nok)
    return code => effects.check(pandocDollar, inner, nok)(code)
  }
  return { ...construct, tokenize }
}

/**
 * Math syntax (`$`, `$$`) with Pandoc's single-dollar rule.
 * @returns The micromark syntax extension, a drop-in for `math()`.
 */
export function pandocDollarMath(): Extension {
  const base = math()
  const text = base.text?.[codes.dollarSign]
  /* v8 ignore next 3 -- micromark-extension-math always registers one text construct for `$`. */
  if (text === undefined || Array.isArray(text)) {
    throw new TypeError('micromark-extension-math: expected one text construct for "$"')
  }
  return { ...base, text: { ...base.text, [codes.dollarSign]: guard(text) } }
}
