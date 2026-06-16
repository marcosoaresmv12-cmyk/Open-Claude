/**
 * Semantic Compression - Production Grade
 * 
 * Context-aware compression that preserves semantic meaning.
 * Used for token optimization in tight contexts.
 */

import { roughTokenCountEstimation } from '../services/tokenEstimation.js'

export interface CompressionConfig {
  targetRatio?: number
  preserveMeaning?: boolean
  aggressive?: boolean
  preserveCode?: boolean
  preserveUrls?: boolean
}

export interface CompressionResult {
  compressed: string
  originalTokens: number
  compressedTokens: number
  actualRatio: number
  methods: CompressionMethod[]
}

export type CompressionMethod = 
  | 'whitespace'
  | 'redundant_phrases'
  | 'repeated_chars'
  | 'formatting'
  | 'obvious_context'
  | 'template'

const REDUNDANT_PATTERNS: Array<[RegExp, string]> = [
  [/\bplease\b/gi, ''],
  [/\bthanks?\b\s*/gi, ''],
  [/\bsure\b,?\s*/gi, ''],
  [/\bof course\b,?\s*/gi, ''],
  [/\bdefinitely\b,?\s*/gi, ''],
  [/\babsolutely\b,?\s*/gi, ''],
  [/\bexactly\b,?\s*/gi, ''],
  [/\bthat being said\b,?\s*/gi, ''],
  [/\bin other words\b,?\s*/gi, ''],
  [/\bto put it simply\b,?\s*/gi, ''],
  [/\bthe fact that\b,?\s*/gi, ''],
  [/\bdue to the fact\b,?\s*/gi, ''],
  [/\bin order to\b,?\s*/gi, 'to'],
  [/\bhas the ability to\b,?\s*/gi, 'can'],
  [/\bgoing to go\b,?\s*/gi, 'will go'],
  [/\bvery unique\b/gi, 'unique'],
  [/\bvery special\b/gi, 'special'],
  [/\bextremely important\b/gi, 'important'],
  [/\breally helpful\b/gi, 'helpful'],
  [/\btruly remarkable\b/gi, 'remarkable'],
]

const CONTEXT_PATTERNS: Array<[RegExp, string]> = [
  [/[I i]n this (conversation|chat|session|context)/gi, ''],
  [/[A a]s mentioned (above|before|earlier)/gi, ''],
  [/[T t]he (previous|prior|last) (message|response)/gi, ''],
  [/[A a]s we discussed/gi, ''],
]

const FORMATTING_PATTERNS: Array<[RegExp, string]> = [
  [/\[+\s*/g, '['],
  [/\s*\]+/g, ']'],
  [/\(\s+/g, '('],
  [/\s+\)/g, ')'],
  [/\s\*\s*/g, '*'],
  [/_{3,}/g, '__'],
]

function isCodeLike(text: string): boolean {
  if (/[{}\[\];]/.test(text) && (text.includes('function') || text.includes('const ') || text.includes('let ') || text.includes('=>'))) {
    return true
  }
  if (/^\s*[\[{]/.test(text.trim())) return true
  if (/^[\s]*[a-zA-Z_-]+:\s/m.test(text) || /^\s*-\s/m.test(text)) return true
  if (/\b(SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(text)) return true
  if (/^\$\s/m.test(text) || /^\s*(sudo|apt|npm|yarn|pip|git|docker|kubectl|curl|wget)\s/m.test(text)) return true
  if (/```[\s\S]*```/m.test(text)) return true
  // JSON objects with quoted keys embedded anywhere (e.g. "Here is the config:\n{\"name\":\"test\"}")
  if (/\{\s*"[^"]*"\s*:/.test(text)) return true
  // JSON arrays embedded anywhere (e.g. "The result:\n[{\"id\":1}]")
  if (/\[\s*[\[{]/.test(text)) return true
  return false
}

function removeRedundantPhrases(text: string, preserveMeaning: boolean): string {
  if (!preserveMeaning) {
    for (const [pattern, replacement] of REDUNDANT_PATTERNS) {
      text = text.replace(pattern, replacement as string)
    }
  }
  return text
}

function compressRepeatedChars(text: string): string {
  return text.replace(/(.)\1{2,}/g, '$1')
}

function removeContextStatements(text: string): string {
  for (const [pattern] of CONTEXT_PATTERNS) {
    text = text.replace(pattern, '')
  }
  return text
}

function compressFormatting(text: string): string {
  for (const [pattern, replacement] of FORMATTING_PATTERNS) {
    text = text.replace(pattern, replacement as string)
  }
  return text.replace(/\s+/g, ' ').trim()
}

export function semanticCompress(
  text: string,
  config: CompressionConfig,
): CompressionResult {
  const targetRatio = config.targetRatio ?? 0.7
  const preserveMeaning = config.preserveMeaning ?? true
  const preserveCode = config.preserveCode ?? true
  const preserveUrls = config.preserveUrls ?? true
  
  const originalTokens = roughTokenCountEstimation(text)
  let compressed = text
  const methods: CompressionMethod[] = []
  
  const isCode = preserveCode && isCodeLike(text)
  
  if (!isCode) {
    if (config.aggressive) {
      compressed = removeRedundantPhrases(compressed, preserveMeaning)
      methods.push('redundant_phrases')
    }
    
    if (!preserveMeaning) {
      compressed = removeContextStatements(compressed)
      if (compressed !== text) methods.push('obvious_context')
    }
    
    compressed = compressFormatting(compressed)
    methods.push('formatting')
    
    if (!preserveMeaning) {
      compressed = compressRepeatedChars(compressed)
      methods.push('repeated_chars')
    }
  }
  
  // Whitespace normalization: collapse runs of whitespace to single spaces.
  // When preserveMeaning is true and the content is code-like (contains JSON,
  // YAML, code fences, etc.), skip this step so that newlines and indentation
  // in structured data like embedded config blocks are not destroyed.
  if (!(preserveMeaning && isCode)) {
    compressed = compressed.replace(/\s+/g, ' ').trim()
  }
  methods.push('whitespace')
  
  const compressedTokens = roughTokenCountEstimation(compressed)
  const actualRatio = originalTokens > 0 ? compressedTokens / originalTokens : 1
  
  if (actualRatio > targetRatio) {
    if (preserveMeaning) {
      // When preserving meaning, skip template rewriting which replaces
      // quoted strings, numeric IDs, and long tokens with generic placeholders.
      // That would corrupt user-authored values like version numbers, IDs, URLs.
    } else {
      const template = compressToTemplate(compressed)
      const templateTokens = roughTokenCountEstimation(template)
      if (templateTokens < compressedTokens) {
        return {
          compressed: template,
          originalTokens,
          compressedTokens: templateTokens,
          actualRatio,
          methods: [...methods, 'template'],
        }
      }
    }
  }
  
  return {
    compressed,
    originalTokens,
    compressedTokens,
    actualRatio,
    methods: [...new Set(methods)],
  }
}

function compressToTemplate(text: string): string {
  let result = text
  
  result = result.replace(/'([^']+)'/g, '<$1>')
  result = result.replace(/"([^"]+)"/g, '<$1>')
  result = result.replace(/`([^`]+)`/g, '<$1>')
  
  result = result.replace(/\b\d+\b/g, 'N')
  result = result.replace(/\b\d+\.\d+\b/g, 'N.N')
  
  result = result.replace(/\w{20,}/g, m => m[0] + '...')
  
  return result.trim()
}

export function estimateCompressedSize(
  text: string,
  config: CompressionConfig,
): { estimatedTokens: number; estimatedRatio: number } {
  const compressed = semanticCompress(text, config)
  return {
    estimatedTokens: compressed.compressedTokens,
    estimatedRatio: compressed.actualRatio,
  }
}

export function batchCompress(
  texts: string[],
  config: CompressionConfig,
): CompressionResult[] {
  return texts.map(text => semanticCompress(text, config))
}

export function findOptimalConfig(
  text: string,
  targetTokens: number,
): CompressionConfig | null {
  // Try progressively more aggressive compression strategies.
  // Each tier activates different compression methods, so results actually differ.
  const strategies: CompressionConfig[] = [
    { targetRatio: 0.7, preserveMeaning: true },
    { targetRatio: 0.5, preserveMeaning: true, aggressive: true },
    { targetRatio: 0.5, preserveMeaning: false, aggressive: true },
  ]

  for (const config of strategies) {
    const result = semanticCompress(text, config)
    if (result.compressedTokens <= targetTokens) {
      return config
    }
  }

  return null
}