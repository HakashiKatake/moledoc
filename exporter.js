/**
 * MoleDoc — Export Formatter
 * Convert markdown documentation to MD / XML / JSON / TXT formats
 */

/**
 * Parse markdown into structured sections
 */
function parseSections(markdown) {
  const lines = markdown.split('\n');
  const sections = [];
  let current = { heading: '', level: 0, content: [] };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);

    if (headingMatch) {
      // Save previous section
      if (current.content.length > 0 || current.heading) {
        sections.push({
          heading: current.heading,
          level: current.level,
          content: current.content.join('\n').trim(),
        });
      }
      current = {
        heading: headingMatch[2].trim(),
        level: headingMatch[1].length,
        content: [],
      };
    } else {
      current.content.push(line);
    }
  }

  // Save last section
  if (current.content.length > 0 || current.heading) {
    sections.push({
      heading: current.heading,
      level: current.level,
      content: current.content.join('\n').trim(),
    });
  }

  return sections;
}

/**
 * Export to Markdown (passthrough with optional cleanup)
 */
function toMarkdown(markdown) {
  return markdown;
}

/**
 * Export to XML format with semantic tags
 */
function toXML(markdown, title = 'Documentation') {
  const sections = parseSections(markdown);

  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
  xml += `<documentation title="${escapeXml(title)}">\n`;

  for (const section of sections) {
    if (!section.heading && !section.content) continue;

    const tag = section.level <= 1 ? 'chapter' : section.level <= 3 ? 'section' : 'subsection';
    xml += `  <${tag}`;
    if (section.heading) xml += ` title="${escapeXml(section.heading)}"`;
    xml += `>\n`;

    if (section.content) {
      // Split content into paragraphs and code blocks
      const parts = splitContentParts(section.content);
      for (const part of parts) {
        if (part.type === 'code') {
          xml += `    <code language="${escapeXml(part.language)}">\n`;
          xml += `      <![CDATA[${part.content}]]>\n`;
          xml += `    </code>\n`;
        } else if (part.content.trim()) {
          xml += `    <text>${escapeXml(part.content.trim())}</text>\n`;
        }
      }
    }

    xml += `  </${tag}>\n`;
  }

  xml += `</documentation>\n`;
  return xml;
}

/**
 * Export to structured JSON
 */
function toJSON(markdown, title = 'Documentation', meta = {}) {
  const sections = parseSections(markdown);

  const doc = {
    title,
    generatedBy: 'MoleDoc',
    generatedAt: new Date().toISOString(),
    ...meta,
    sections: sections
      .filter(s => s.heading || s.content)
      .map((section, i) => ({
        id: i + 1,
        heading: section.heading || null,
        level: section.level,
        content: section.content || '',
        wordCount: (section.content || '').split(/\s+/).filter(Boolean).length,
      })),
    totalSections: sections.length,
    totalWords: markdown.split(/\s+/).filter(Boolean).length,
  };

  return JSON.stringify(doc, null, 2);
}

/**
 * Export to plain text (strip all markdown formatting)
 */
function toPlainText(markdown) {
  let text = markdown;

  // Remove HTML tags
  text = text.replace(/<[^>]+>/g, '');

  // Convert headings to plain text with underlines
  text = text.replace(/^#{1,6}\s+(.+)$/gm, (_, heading) => {
    return `\n${heading}\n${'='.repeat(heading.length)}\n`;
  });

  // Remove bold/italic markers
  text = text.replace(/\*\*(.+?)\*\*/g, '$1');
  text = text.replace(/\*(.+?)\*/g, '$1');
  text = text.replace(/__(.+?)__/g, '$1');
  text = text.replace(/_(.+?)_/g, '$1');

  // Convert links to plain text
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Keep code blocks but remove fences
  text = text.replace(/```\w*\n/g, '\n');
  text = text.replace(/```/g, '');

  // Remove inline code backticks
  text = text.replace(/`([^`]+)`/g, '$1');

  // Remove horizontal rules
  text = text.replace(/^---+$/gm, '');

  // Remove blockquote markers
  text = text.replace(/^>\s?/gm, '');

  // Remove list markers but keep content
  text = text.replace(/^[\s]*[-*+]\s/gm, '  • ');
  text = text.replace(/^[\s]*\d+\.\s/gm, '  ');

  // Clean up excessive newlines
  text = text.replace(/\n{4,}/g, '\n\n\n');
  text = text.trim();

  return text;
}

/**
 * Main export function
 */
function exportAs(markdown, format, title = 'Documentation', meta = {}) {
  switch (format.toLowerCase()) {
    case 'xml':
      return { content: toXML(markdown, title), mime: 'application/xml', ext: 'xml' };
    case 'json':
      return { content: toJSON(markdown, title, meta), mime: 'application/json', ext: 'json' };
    case 'txt':
    case 'text':
      return { content: toPlainText(markdown), mime: 'text/plain', ext: 'txt' };
    case 'md':
    case 'markdown':
    default:
      return { content: toMarkdown(markdown), mime: 'text/markdown', ext: 'md' };
  }
}

// === Helpers ===

function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitContentParts(content) {
  const parts = [];
  const codeBlockRegex = /```(\w*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;

  while ((match = codeBlockRegex.exec(content)) !== null) {
    // Text before code block
    if (match.index > lastIndex) {
      parts.push({ type: 'text', content: content.slice(lastIndex, match.index) });
    }
    // Code block
    parts.push({ type: 'code', language: match[1] || 'text', content: match[2].trim() });
    lastIndex = match.index + match[0].length;
  }

  // Remaining text
  if (lastIndex < content.length) {
    parts.push({ type: 'text', content: content.slice(lastIndex) });
  }

  return parts;
}

module.exports = { exportAs, toMarkdown, toXML, toJSON, toPlainText };
