import { Paper, Typography, IconButton, Tooltip } from '@mui/material';
import React, { useState } from 'react';
import { Pin, PinAngle, Archive } from 'react-bootstrap-icons';
import axios from 'axios';

// Plain-text preview. The list API truncates content to 150 chars, which can cut a tag
// in half, so also drop a trailing unclosed tag; tags become spaces so words don't run together.
const previewText = (html) =>
    (html || '')
        .replace(/<[^>]*(>|$)/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);

// inlineActions: show pin / colour / archive as an always-visible row (touch screens and
// the phone layout have no hover); otherwise they appear on hover as before.
const NotesV2LeftCard = ({ note, handleNoteClick, setLoading, fetchNotes, setNotes, inlineActions = false }) => {
    const [hover, setHover] = useState(false);
    const showHoverActions = hover && !inlineActions;
    const colors = [
        { code: '#5c2b29', name: 'Red' },
        { code: '#345920', name: 'Green' },
        { code: '#614a19', name: 'Brown' },
    ];

    const updateNoteField = (id, updatedFields) => {
        setNotes(prev =>
            prev.map(n => (n._id === id ? { ...n, ...updatedFields } : n))
        );
    };

    const pinNote = async (id) => {
        updateNoteField(id, { pinned: !note.pinned }); // Optimistic toggle
        try {
            const config = { withCredentials: true };
            await axios.put(`/api/notes/${id}`, { pinned: true }, config);
            await fetchNotes();
        } catch (e) {
            console.error("Failed to pin/unpin note", e);
        }
    };

    const noteArchive = async (id) => {
        try {
            const config = { withCredentials: true };
            await axios.put(`/api/notes/${id}`, { archived: true }, config);
            await fetchNotes();
        } catch (e) {
            console.error("Failed to archive note", e);
        }
    };

    const changeColor = async (color) => {
        updateNoteField(note._id, { color }); // Optimistic color update
        try {
            const config = { withCredentials: true };
            await axios.put(`/api/notes/${note._id}`, { color }, config);
            await fetchNotes();
        } catch (e) {
            console.error("Failed to update color", e);
        }
    };

    return (
        <Paper
            key={note?._id}
            onClick={() => handleNoteClick(note)}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            style={{
                padding: '10px',
                marginBottom: '10px',
                borderRadius: '10px',
                cursor: 'pointer',
                backgroundColor: note.color,
                color: '#e8eaed',
                position: 'relative',
                transition: 'background-color 0.3s ease',
            }}
        >
            
            {showHoverActions && (
                <IconButton
                    onClick={(e) => {
                        e.stopPropagation();
                        pinNote(note._id);
                    }}
                    size="small"
                    sx={{
                        position: 'absolute',
                        top: 4,
                        right: 4,
                        color: 'white',
                        backgroundColor: 'rgba(0,0,0,0.3)',
                        '&:hover': {
                            backgroundColor: 'rgba(0,0,0,0.5)',
                        },
                    }}
                >
                    {note.pinned ? <Pin /> : <PinAngle />}
                </IconButton>
            )}

            {showHoverActions && (
                <div
                    style={{
                        position: 'absolute',
                        bottom: 4,
                        right: 4,
                        display: 'flex',
                        gap: '8px',
                        zIndex: 1,
                        padding: '4px',
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    {colors.map(({ code, name }) => (
                        <Tooltip key={code} title={`Set ${name}`} arrow>
                            <div
                                onClick={() => changeColor(code)}
                                style={{
                                    width: 20,
                                    height: 20,
                                    borderRadius: '50%',
                                    backgroundColor: code,
                                    border: '1px solid white',
                                    cursor: 'pointer',
                                }}
                            />
                        </Tooltip>
                    ))}

                    <Archive
                        onClick={() => noteArchive(note._id)}
                        style={{
                            width: 20,
                            height: 20,
                            marginLeft: 5,
                            cursor: 'pointer',
                        }}
                    />
                </div>
            )}

            <Typography variant="subtitle1" className="notesv2-card-title" style={{ fontWeight: 600 }}>
                {note.title || 'Untitled'}
            </Typography>
            <Typography variant="body2" className="notesv2-card-preview" style={{ color: '#ccc', overflow: 'hidden' }}>
                {previewText(note.content)}...
            </Typography>

            {inlineActions && (
                <div className="notesv2-card-actions" onClick={(e) => e.stopPropagation()}>
                    {/* right-aligned: keeps them clear of the floating chat button (bottom-left) */}
                    <span className="notesv2-spacer" />
                    <IconButton
                        aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
                        onClick={() => pinNote(note._id)}
                        sx={{ width: 44, height: 44, color: 'white' }}
                    >
                        {note.pinned ? <Pin /> : <PinAngle />}
                    </IconButton>
                    {colors.map(({ code, name }) => (
                        <button
                            key={code}
                            type="button"
                            className="notesv2-swatch"
                            aria-label={`Set ${name}`}
                            title={`Set ${name}`}
                            aria-pressed={note.color === code}
                            onClick={() => changeColor(code)}
                        >
                            <span style={{ backgroundColor: code }} />
                        </button>
                    ))}
                    <IconButton
                        aria-label="Archive note"
                        onClick={() => noteArchive(note._id)}
                        sx={{ width: 44, height: 44, color: 'white' }}
                    >
                        <Archive />
                    </IconButton>
                </div>
            )}
        </Paper>
    );
};


export default NotesV2LeftCard;
