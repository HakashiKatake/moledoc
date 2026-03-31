/**
 * MoleDoc — AI Doc Optimizer
 * Transforms bloated human-readable docs into structured,
 * execution-first knowledge units optimized for LLM agents.
 *
 * No LLM needed — uses smart heuristic parsing and compression.
 */

// ============================================================
//  BLOAT PATTERNS — phrases that waste tokens
// ============================================================

const FILLER_PHRASES = [
  // Tutorial fluff
  /in this (?:tutorial|guide|article|section|chapter|page),?\s*(?:we will|you will|we'll|you'll|we|you)\s*/gi,
  /let'?s (?:get started|begin|dive in|take a look|see how|explore|learn)/gi,
  /(?:as (?:you can see|mentioned (?:above|below|earlier|previously)|we (?:discussed|saw|learned)))/gi,
  /(?:first|before we begin),?\s*(?:let's|we need to|you need to|make sure)/gi,
  /(?:now that (?:we've|you've|we|you) (?:learned|seen|understood|set up|installed))/gi,
  /(?:congratulations|great job|well done)!?\s*(?:you(?:'ve| have)?|we(?:'ve| have)?)\s*/gi,
  /(?:in the (?:next|previous|following) (?:section|chapter|step|tutorial))/gi,
  /(?:for more (?:information|details|examples),?\s*(?:see|visit|check|refer to|read))/gi,

  // Marketing fluff
  /(?:powerful|seamless|robust|scalable|flexible|lightweight|blazing[- ]fast|cutting[- ]edge|industry[- ]leading|enterprise[- ]grade|battle[- ]tested|production[- ]ready|world[- ]class|state[- ]of[- ]the[- ]art|next[- ]generation|best[- ]in[- ]class)/gi,

  // Verbosity
  /it(?:'s| is) (?:important|worth|useful|helpful) (?:to (?:note|mention|remember|understand|know) that)\s*/gi,
  /(?:please )?(?:note|notice|remember|keep in mind|be aware) that\s*/gi,
  /(?:essentially|basically|simply put|in other words|that is to say|to put it simply),?\s*/gi,
  /(?:as a matter of fact|at the end of the day|when all is said and done)/gi,
  /(?:it goes without saying|needless to say)/gi,

  // Padding
  /^\s*(?:the following (?:example|code|snippet|table|diagram) (?:shows|demonstrates|illustrates)):?\s*$/gim,
  /^\s*(?:here(?:'s| is) (?:an? )?(?:example|sample|snippet|demo|overview)):?\s*$/gim,
  /^\s*(?:(?:let's|let us) (?:look at|examine|explore|consider) (?:an? )?(?:example|case|scenario)):?\s*$/gim,
];

const FILLER_SENTENCES = [
  /^this (?:is|was) (?:a |an )?(?:very |really )?(?:common|typical|standard|basic|simple|straightforward) (?:pattern|approach|technique|method|way|example)\.?\s*$/gim,
  /^you (?:can|could|might|may) also (?:want to |need to )?(?:use|try|consider|check out|look at|explore) .*\.?\s*$/gim,
  /^there are (?:many|several|various|multiple|different) (?:ways|methods|approaches|options|strategies) to .*\.?\s*$/gim,
];

// ============================================================
//  KNOWLEDGE UNIT EXTRACTORS
// ============================================================

/**
 * Classify a markdown section into a knowledge unit type
 */
function classifySection(heading, content) {
  const h = heading.toLowerCase();
  const c = content.toLowerCase();

  // API / Reference
  if (/(?:api|reference|method|function|class|interface|type|endpoint|route|parameter|prop|properties|attributes|options|config|configuration|arguments|return|response)/.test(h)) {
    return 'API';
  }

  // Installation / Setup
  if (/(?:install|setup|set up|getting started|quick start|prerequisite|requirement|dependencies)/.test(h)) {
    return 'SETUP';
  }

  // Example / Usage
  if (/(?:example|usage|sample|demo|tutorial|how to|walkthrough|recipe|cookbook)/.test(h)) {
    return 'EXAMPLE';
  }

  // Gotchas / Caveats
  if (/(?:gotcha|caveat|pitfall|warning|caution|known issue|limitation|troubleshoot|debug|error|common mistake|faq|tip)/.test(h)) {
    return 'GOTCHA';
  }

  // Workflow / Guide
  if (/(?:guide|workflow|step|process|migration|upgrade|deploy|build|test)/.test(h)) {
    return 'WORKFLOW';
  }

  // Concept / Overview
  if (/(?:concept|overview|introduction|about|what is|background|architecture|design|philosophy|principle)/.test(h)) {
    return 'CONCEPT';
  }

  // Content-based classification
  const codeBlockCount = (content.match(/```/g) || []).length / 2;
  const hasSignature = /(?:function|const|let|var|class|def |fn |func |public |private |import |from |require\()/.test(c);
  const hasParams = /(?:param|@param|args|argument|option|type:|returns?:|\|\s*\w+\s*\|)/.test(c);
  const hasWarning = /(?:⚠️|⚡|💡|📝|warning|caution|important|note:|tip:)/i.test(content);

  if (hasParams && hasSignature) return 'API';
  if (codeBlockCount >= 2) return 'EXAMPLE';
  if (hasWarning) return 'GOTCHA';
  if (codeBlockCount === 1 && content.length < 500) return 'EXAMPLE';

  return 'CONCEPT';
}

/**
 * Extract code blocks from content
 */
function extractCodeBlocks(content) {
  const blocks = [];
  const regex = /```(\w*)\n([\s\S]*?)```/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    blocks.push({ language: match[1] || 'text', code: match[2].trim() });
  }
  return blocks;
}

/**
 * Extract key-value pairs (like params, options, config)
 */
function extractKeyValues(content) {
  const pairs = [];

  // Table rows: | key | value |
  const tableRegex = /\|\s*`?(\w+)`?\s*\|\s*(.+?)\s*\|/g;
  let match;
  while ((match = tableRegex.exec(content)) !== null) {
    if (match[1].toLowerCase() !== 'parameter' && match[1].toLowerCase() !== 'name') {
      pairs.push({ key: match[1], value: match[2].replace(/\|/g, '').trim() });
    }
  }

  // Definition-style: `key` - description / `key`: description
  const defRegex = /[*-]\s*`(\w+)`\s*[-:–]\s*(.+)/g;
  while ((match = defRegex.exec(content)) !== null) {
    pairs.push({ key: match[1], value: match[2].trim() });
  }

  return pairs;
}

// ============================================================
//  COMPRESSION ENGINE
// ============================================================

/**
 * Remove filler phrases and sentences from text
 */
function stripBloat(text) {
  let result = text;

  // Remove filler phrases
  for (const pattern of FILLER_PHRASES) {
    result = result.replace(pattern, '');
  }

  // Remove filler sentences
  for (const pattern of FILLER_SENTENCES) {
    result = result.replace(pattern, '');
  }

  // Remove empty lines created by removal
  result = result.replace(/\n{3,}/g, '\n\n');

  return result.trim();
}

/**
 * Compress a paragraph into a concise bullet point
 */
function compressParagraph(text) {
  // If it's already short, keep it
  if (text.length < 100) return text;

  // Remove relative clauses and subordinate clauses
  let compressed = text
    .replace(/,?\s*which (?:is|are|was|were|means|allows|enables|provides|makes)\s+[^,.]+/gi, '')
    .replace(/,?\s*that (?:is|are|was|means|allows|enables)\s+[^,.]+/gi, '')
    .replace(/\s*\((?:i\.?e\.?|e\.?g\.?|for (?:example|instance)|such as|like)[^)]*\)/gi, '')
    .trim();

  // If still too long, take the first sentence
  if (compressed.length > 200) {
    const firstSentence = compressed.match(/^[^.!?]+[.!?]/);
    if (firstSentence) compressed = firstSentence[0];
  }

  return compressed;
}

/**
 * Compress code blocks — remove verbose comments, keep essentials
 */
function compressCode(code) {
  return code
    .split('\n')
    .filter(line => {
      const trimmed = line.trim();
      // Remove verbose comments
      if (/^\/\/\s*(?:this|the|we|you|here|now|next|import|note|todo)/i.test(trimmed)) return false;
      if (/^#\s*(?:this|the|we|you|here|now|next|import|note|todo)/i.test(trimmed)) return false;
      // Keep all other lines
      return true;
    })
    .join('\n')
    .trim();
}

// ============================================================
//  KNOWLEDGE UNIT FORMATTER
// ============================================================

/**
 * Format a section as a structured knowledge unit
 */
function formatKnowledgeUnit(type, heading, content) {
  const codeBlocks = extractCodeBlocks(content);
  const keyValues = extractKeyValues(content);
  const strippedContent = stripBloat(content);

  // Remove code blocks from text for separate processing
  let textOnly = strippedContent.replace(/```[\s\S]*?```/g, '').trim();

  // Compress text paragraphs
  const paragraphs = textOnly.split(/\n\n+/).filter(p => p.trim().length > 10);
  const compressed = paragraphs.map(p => {
    if (p.startsWith('-') || p.startsWith('*') || p.startsWith('|') || p.startsWith('#')) return p;
    return compressParagraph(p);
  });

  let output = '';

  switch (type) {
    case 'API':
      output += `[API: ${heading}]\n\n`;
      if (compressed.length > 0) {
        output += `Purpose: ${compressed[0]}\n\n`;
      }
      if (keyValues.length > 0) {
        output += `Parameters:\n`;
        keyValues.forEach(kv => {
          output += `  ${kv.key}: ${kv.value}\n`;
        });
        output += `\n`;
      }
      if (codeBlocks.length > 0) {
        output += `Signature:\n\`\`\`${codeBlocks[0].language}\n${compressCode(codeBlocks[0].code)}\n\`\`\`\n\n`;
        if (codeBlocks.length > 1) {
          output += `Usage:\n\`\`\`${codeBlocks[1].language}\n${compressCode(codeBlocks[1].code)}\n\`\`\`\n`;
        }
      }
      break;

    case 'SETUP':
      output += `[Setup: ${heading}]\n\n`;
      // Keep install commands and minimal text
      if (codeBlocks.length > 0) {
        codeBlocks.forEach(cb => {
          output += `\`\`\`${cb.language}\n${cb.code}\n\`\`\`\n\n`;
        });
      }
      // Keep only bullet points and short text
      compressed.filter(p => p.startsWith('-') || p.startsWith('*') || p.length < 150).forEach(p => {
        output += `${p}\n`;
      });
      break;

    case 'EXAMPLE':
      output += `[Example: ${heading}]\n\n`;
      if (compressed.length > 0) {
        output += `${compressed[0]}\n\n`;
      }
      // Keep first 2 code blocks max
      codeBlocks.slice(0, 2).forEach(cb => {
        output += `\`\`\`${cb.language}\n${compressCode(cb.code)}\n\`\`\`\n\n`;
      });
      break;

    case 'GOTCHA':
      output += `[Gotcha: ${heading}]\n\n`;
      compressed.forEach(p => {
        output += `⚠ ${p}\n`;
      });
      if (codeBlocks.length > 0) {
        output += `\n\`\`\`${codeBlocks[0].language}\n${compressCode(codeBlocks[0].code)}\n\`\`\`\n`;
      }
      break;

    case 'WORKFLOW':
      output += `[Workflow: ${heading}]\n\n`;
      // Preserve steps structure
      compressed.forEach((p, i) => {
        if (p.match(/^\d+\./)) {
          output += `${p}\n`;
        } else if (p.startsWith('-') || p.startsWith('*')) {
          output += `${p}\n`;
        } else {
          output += `Step ${i + 1}: ${p}\n`;
        }
      });
      if (codeBlocks.length > 0) {
        output += `\n`;
        codeBlocks.slice(0, 2).forEach(cb => {
          output += `\`\`\`${cb.language}\n${compressCode(cb.code)}\n\`\`\`\n\n`;
        });
      }
      break;

    case 'CONCEPT':
    default:
      output += `[Concept: ${heading}]\n\n`;
      if (compressed.length > 0) {
        output += `What: ${compressed[0]}\n`;
      }
      if (compressed.length > 1) {
        output += `Why: ${compressed[1]}\n`;
      }
      if (codeBlocks.length > 0) {
        output += `\n\`\`\`${codeBlocks[0].language}\n${compressCode(codeBlocks[0].code)}\n\`\`\`\n`;
      }
      break;
  }

  return output.trim();
}

// ============================================================
//  MAIN OPTIMIZER
// ============================================================

/**
 * Parse markdown into sections
 */
function parseSections(markdown) {
  const lines = markdown.split('\n');
  const sections = [];
  let current = { heading: '', level: 0, lines: [] };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);

    if (headingMatch) {
      if (current.heading || current.lines.length > 0) {
        sections.push({
          heading: current.heading,
          level: current.level,
          content: current.lines.join('\n').trim(),
        });
      }
      current = {
        heading: headingMatch[2].trim()
          .replace(/^\d+\.\s*/, '')   // Remove leading numbers
          .replace(/^📑\s*/, '')      // Remove emojis
          .replace(/^📖\s*/, '')
          .replace(/^Source \d+:\s*/, ''),
        level: headingMatch[1].length,
        lines: [],
      };
    } else {
      current.lines.push(line);
    }
  }

  if (current.heading || current.lines.length > 0) {
    sections.push({
      heading: current.heading,
      level: current.level,
      content: current.lines.join('\n').trim(),
    });
  }

  return sections;
}

/**
 * Check if a section is metadata/navigation that should be skipped
 */
function isSkippableSection(heading, content) {
  const h = heading.toLowerCase();

  // Skip navigation, TOC, metadata
  if (/^(?:table of contents|contents|toc|navigation|breadcrumb|menu|index|changelog|license|contributing|related (?:pages|links|articles))$/.test(h)) return true;

  // Skip if content is just links (TOC-like)
  const linkCount = (content.match(/\[.*?\]\(.*?\)/g) || []).length;
  const lineCount = content.split('\n').filter(l => l.trim()).length;
  if (linkCount > 3 && linkCount / lineCount > 0.7) return true;

  // Skip empty or near-empty
  if (content.replace(/[>\s\-|#]/g, '').length < 30) return true;

  return false;
}

/**
 * Main optimization function
 *
 * @param {string} markdown - Raw scraped markdown
 * @param {object} options
 * @param {number} options.maxTokens - Target max token budget (default 8000)
 * @param {string} options.mode - 'structured' (tagged units) or 'compressed' (minimal prose)
 * @returns {object} { optimized, stats }
 */
function optimizeDocs(markdown, options = {}) {
  const {
    maxTokens = 8000,
    mode = 'structured',
  } = options;

  const maxChars = maxTokens * 4; // ~4 chars per token estimate
  const sections = parseSections(markdown);
  const originalTokens = Math.ceil(markdown.length / 4);

  // Phase 1: Filter out skippable sections
  const validSections = sections.filter(s =>
    !isSkippableSection(s.heading, s.content)
  );

  // Phase 2: Classify and transform each section
  const units = validSections.map(section => {
    const type = classifySection(section.heading, section.content);
    const formatted = formatKnowledgeUnit(type, section.heading, section.content);
    return {
      type,
      heading: section.heading,
      formatted,
      tokens: Math.ceil(formatted.length / 4),
      priority: getPriority(type),
    };
  });

  // Phase 3: Budget allocation — prioritize by type
  // Priority: API > GOTCHA > SETUP > WORKFLOW > EXAMPLE > CONCEPT
  units.sort((a, b) => b.priority - a.priority);

  let totalChars = 0;
  const included = [];
  const excluded = [];

  for (const unit of units) {
    if (totalChars + unit.formatted.length <= maxChars) {
      included.push(unit);
      totalChars += unit.formatted.length;
    } else {
      // Try to fit a compressed version
      const shortVersion = unit.formatted.substring(0, Math.max(200, maxChars - totalChars));
      if (maxChars - totalChars > 200) {
        included.push({ ...unit, formatted: shortVersion + '\n[... truncated]' });
        totalChars += shortVersion.length;
      } else {
        excluded.push(unit);
      }
    }
  }

  // Re-sort included by original order for logical flow
  // SETUP first, then CONCEPT, WORKFLOW, API, EXAMPLE, GOTCHA
  const orderMap = { SETUP: 0, CONCEPT: 1, WORKFLOW: 2, API: 3, EXAMPLE: 4, GOTCHA: 5 };
  included.sort((a, b) => (orderMap[a.type] || 3) - (orderMap[b.type] || 3));

  // Phase 4: Build final output
  const docTitle = sections.length > 0 ? sections[0].heading : 'Documentation';
  let output = '';

  output += `# ${docTitle} — Execution Reference\n\n`;
  output += `> Optimized for LLM agents by MoleDoc\n`;
  output += `> Original: ~${originalTokens.toLocaleString()} tokens → Optimized: ~${Math.ceil(totalChars / 4).toLocaleString()} tokens (${Math.round((1 - totalChars / markdown.length) * 100)}% reduction)\n\n`;

  // Quick reference index
  output += `## Quick Index\n\n`;
  const typeGroups = {};
  included.forEach(u => {
    if (!typeGroups[u.type]) typeGroups[u.type] = [];
    typeGroups[u.type].push(u.heading);
  });
  for (const [type, headings] of Object.entries(typeGroups)) {
    output += `**${type}**: ${headings.join(' | ')}\n`;
  }
  output += `\n---\n\n`;

  // Knowledge units
  included.forEach(unit => {
    output += unit.formatted + '\n\n---\n\n';
  });

  // Excluded sections note
  if (excluded.length > 0) {
    output += `\n<!-- ${excluded.length} sections excluded to fit token budget: ${excluded.map(e => e.heading).join(', ')} -->\n`;
  }

  output = output.replace(/\n{4,}/g, '\n\n\n').trim() + '\n';

  const optimizedTokens = Math.ceil(output.length / 4);

  return {
    optimized: output,
    stats: {
      originalTokens,
      optimizedTokens,
      reduction: `${Math.round((1 - optimizedTokens / originalTokens) * 100)}%`,
      sectionsTotal: sections.length,
      sectionsIncluded: included.length,
      sectionsExcluded: excluded.length,
      unitBreakdown: Object.entries(typeGroups).map(([type, items]) => ({
        type,
        count: items.length,
      })),
    },
  };
}

/**
 * Priority score for each knowledge unit type
 */
function getPriority(type) {
  const priorities = {
    API: 100,
    GOTCHA: 90,
    SETUP: 80,
    WORKFLOW: 70,
    EXAMPLE: 60,
    CONCEPT: 40,
  };
  return priorities[type] || 50;
}

module.exports = { optimizeDocs, classifySection, stripBloat };
