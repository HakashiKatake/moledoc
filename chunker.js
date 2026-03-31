/**
 * MoleDoc — Smart Chunking Engine
 * Splits large markdown into LLM-ready chunks with metadata
 */

/**
 * Estimate token count (~4 chars per token for English)
 */
function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

/**
 * Split markdown into chunks by heading structure
 * Each H2/H3 section becomes a chunk, with overflow splitting for large sections
 */
function chunkByHeading(markdown, options = {}) {
  const {
    maxTokens = 4000,
    overlap = 200,       // chars of overlap between chunks
    minChunkSize = 100,  // minimum chars for a chunk
  } = options;

  const maxChars = maxTokens * 4;
  const lines = markdown.split('\n');
  const chunks = [];
  let currentChunk = { title: '', lines: [], level: 0 };
  let docTitle = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);

    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();

      // Set doc title from first H1
      if (level === 1 && !docTitle) {
        docTitle = title;
      }

      // If we hit an H2 or H3, finalize the current chunk and start a new one
      if (level <= 3 && currentChunk.lines.length > 0) {
        const content = currentChunk.lines.join('\n').trim();
        if (content.length >= minChunkSize) {
          chunks.push({
            title: currentChunk.title || docTitle || 'Introduction',
            content,
            level: currentChunk.level,
          });
        }
        currentChunk = { title: '', lines: [], level: 0 };
      }

      if (level <= 3) {
        currentChunk.title = title;
        currentChunk.level = level;
      }
    }

    currentChunk.lines.push(line);
  }

  // Finalize last chunk
  if (currentChunk.lines.length > 0) {
    const content = currentChunk.lines.join('\n').trim();
    if (content.length >= minChunkSize) {
      chunks.push({
        title: currentChunk.title || docTitle || 'Content',
        content,
        level: currentChunk.level,
      });
    }
  }

  // Split oversized chunks
  const finalChunks = [];
  for (const chunk of chunks) {
    if (chunk.content.length <= maxChars) {
      finalChunks.push(chunk);
    } else {
      const subChunks = splitLargeChunk(chunk.content, maxChars, overlap);
      subChunks.forEach((sub, idx) => {
        finalChunks.push({
          title: `${chunk.title} (Part ${idx + 1})`,
          content: sub,
          level: chunk.level,
        });
      });
    }
  }

  // Add metadata to each chunk
  return finalChunks.map((chunk, index) => ({
    id: `chunk-${index + 1}`,
    index: index + 1,
    total: finalChunks.length,
    title: chunk.title,
    content: chunk.content,
    tokens: estimateTokens(chunk.content),
    metadata: {
      docTitle: docTitle || 'Documentation',
      section: chunk.title,
      level: chunk.level,
      charCount: chunk.content.length,
    },
  }));
}

/**
 * Split a large text block into smaller pieces with overlap
 */
function splitLargeChunk(text, maxChars, overlapChars) {
  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = start + maxChars;

    if (end < text.length) {
      // Try to break at a paragraph boundary
      const paragraphBreak = text.lastIndexOf('\n\n', end);
      if (paragraphBreak > start + maxChars * 0.5) {
        end = paragraphBreak;
      } else {
        // Try to break at a line boundary
        const lineBreak = text.lastIndexOf('\n', end);
        if (lineBreak > start + maxChars * 0.5) {
          end = lineBreak;
        }
      }
    } else {
      end = text.length;
    }

    chunks.push(text.slice(start, end).trim());
    start = end - overlapChars;

    if (start < 0) start = 0;
    if (start >= text.length) break;
  }

  return chunks;
}

/**
 * Create chunked output with formatted headers
 */
function formatChunkedOutput(chunks, sourceUrl) {
  return chunks.map(chunk => {
    let header = `<!-- chunk:${chunk.id} | section:"${chunk.title}" | tokens:${chunk.tokens} -->\n`;
    header += `# ${chunk.title}\n\n`;
    return header + chunk.content;
  }).join('\n\n---\n\n');
}

module.exports = { chunkByHeading, estimateTokens, formatChunkedOutput };
