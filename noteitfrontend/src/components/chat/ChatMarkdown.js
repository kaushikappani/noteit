// Markdown for AI answers. react-markdown builds React elements and escapes raw HTML,
// so nothing from the model reaches the DOM as markup.
import React from 'react';
import ReactMarkdown, { uriTransformer } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const remarkPlugins = [remarkGfm];

// react-markdown's own transformer turns unsafe schemes into "javascript:void(0)"; drop
// those entirely instead (React warns about javascript: URLs, and a dead link is useless).
const safeUri = (uri) => {
    const safe = uriTransformer(uri);
    return /^javascript:/i.test(safe) ? '' : safe;
};

const chatComponents = {
    a: ({ node, href, children, ...props }) =>
        href ? <a {...props} href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    // Wide tables scroll inside the message instead of widening the page.
    table: ({ node, ...props }) => (
        <div className="nit-ask-table">
            <table {...props} />
        </div>
    ),
    // Don't load remote images into the chat (tracking pixels, layout jumps): link them instead.
    img: ({ src, alt }) => (src ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || 'Image'}</a> : null),
};

// `plain` renders without the chat-only wrappers, for saving an answer as a note.
const ChatMarkdown = ({ children, plain = false }) => {
    const markdown = (
        <ReactMarkdown
            remarkPlugins={remarkPlugins}
            components={plain ? undefined : chatComponents}
            transformLinkUri={safeUri}
            transformImageUri={safeUri}
        >
            {children || ''}
        </ReactMarkdown>
    );
    return plain ? markdown : <div className="nit-ask-md">{markdown}</div>;
};

export default React.memo(ChatMarkdown);
