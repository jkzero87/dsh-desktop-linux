// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import type { Nodes, Root } from 'mdast'
import { afterEach, describe, expect, it } from 'vitest'
import { parseGfmWithMath } from '../src/markdown/parse.ts'
import { MarkdownText } from './markdown-test-components.tsx'

afterEach(cleanup)

/** A real assistant answer (Spanish, Colombian pesos) that used to render its amounts as inline math. */
const REAL = readFileSync(join(import.meta.dirname, 'fixtures/currency-dollars-es.md'), 'utf8')

function collect(node: Nodes, type: string, out: Nodes[] = []): Nodes[] {
  if (node.type === type) out.push(node)
  if ('children' in node) for (const child of node.children) collect(child, type, out)
  return out
}

function mathValues(root: Root): string[] {
  return [...collect(root, 'inlineMath'), ...collect(root, 'math')].map(node => (node as { value: string }).value)
}

describe('single-dollar math follows Pandoc rule', () => {
  it('keeps every currency amount of the real message as text', () => {
    const root = parseGfmWithMath(REAL)
    expect(mathValues(root)).toEqual([])
    const strong = collect(root, 'strong').map(node => collect(node, 'text').map(t => (t as { value: string }).value).join(''))
    expect(strong).toContain('$9,5 billones (91 %) provendrían de los deciles 1 al 9')
    const { container } = render(<MarkdownText text={REAL} />)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('de los $10,4 billones que el Gobierno planea recaudar')
    expect(container.textContent).toContain('aportaría $968.000 millones (9 %)')
    expect([...container.querySelectorAll('strong')].map(s => s.textContent))
      .toContain('$9,5 billones (91 %) provendrían de los deciles 1 al 9')
  })

  it.each([
    ['$x^2$', ['x^2']],
    ['$$a+b$$', ['a+b']],
    ['\\(x\\)', ['x']],
    ['el costo es $5 y $10', []],
    ['$E=mc^2$ y cuesta $3', ['E=mc^2']],
  ])('%s → math %j', (source, math) => {
    expect(mathValues(parseGfmWithMath(source))).toEqual(math)
    const { container } = render(<MarkdownText text={source} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(math.length)
    expect(container.querySelector('.katex-error')).toBeNull()
    if (math.length === 0) expect(container.textContent).toBe(source)
  })

  it.each([
    // opening `$` followed by a space
    ['cuesta $ 5 y $x$', ['x']],
    // closing `$` preceded by a space
    ['de $10 a $x', []],
    // closing `$` followed by a digit
    ['entre $5 y$10', []],
    // `$$` inline and a run of two inside single-dollar math are left to upstream
    ['a $$b$$ c', ['b']],
    ['$a$$b$', ['a$$b']],
    // escaped dollar, code span and a rejected opener before real math
    ['\\$5 y $y$', ['y']],
    ['`$5 y $6` y $z$', ['z']],
    ['$5 y luego $\\alpha$', ['\\alpha']],
    // math spanning a line ending inside one paragraph
    ['$a\nb$', ['a\nb']],
  ])('%j → math %j', (source, math) => {
    expect(mathValues(parseGfmWithMath(source))).toEqual(math)
  })
})
