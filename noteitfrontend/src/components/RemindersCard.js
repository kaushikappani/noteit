import React, { useEffect, useState } from "react";
import axios from "axios";
import { Card, Button, Modal, Form, ListGroup } from "react-bootstrap";
import { ArrowRepeat, PlusCircle } from "react-bootstrap-icons";
import { REPEAT_OPTIONS, isPlace, isRepeating, repeatLabel } from "./notesv2/reminderUtils";


import './css/Remainders.css'; // Import custom CSS

const EMPTY_REMINDER = { description: "", date: "", time: "", repeat: "none" };

const RemindersCard = () => {
    const [reminders, setReminders] = useState([]);
    const [showModal, setShowModal] = useState(false);
    const [newReminder, setNewReminder] = useState(EMPTY_REMINDER);
    const [error, setError] = useState(null);
    const fetchReminders = async () => {
        try {
            const { data } = await axios.get("/api/remainders"); // Correct endpoint for fetching reminders
            setReminders(data);
        } catch (error) {
            console.error("Error fetching reminders:", error);
        }
    };
    useEffect(() => {
        

        fetchReminders();
    }, []);

    const handleOpenModal = () => {
        setError(null);
        setShowModal(true);
    };
    const handleCloseModal = () => setShowModal(false);

    const handleChange = (e) => {
        const { name, value } = e.target;
        setNewReminder((prev) => ({ ...prev, [name]: value }));
    };

    const handleSubmit = async () => {
        try {
            // Combine date and time (local) into one moment. The API wants an ISO string: a bare
            // millisecond number isn't a date it accepts.
            const combinedDateTime = new Date(`${newReminder.date}T${newReminder.time}`);
            if (!newReminder.date || !newReminder.time || Number.isNaN(combinedDateTime.getTime())) {
                setError("Pick a date and a time.");
                return;
            }

            await axios.post("/api/remainders/add", {
                description: newReminder.description,
                date: combinedDateTime.toISOString(),
                repeat: newReminder.repeat,
            });
            setNewReminder(EMPTY_REMINDER);
            handleCloseModal();
            fetchReminders();
        } catch (error) {
            console.error("Error adding reminder:", error);
            setError((error.response && error.response.data && error.response.data.message) || "Couldn't add the reminder.");
        }
    };

    return (
        <Card className="reminders-card shadow-sm rounded">
            <Card.Body>
                <div className="d-flex justify-content-between align-items-center mb-3">
                    <Card.Title className="mb-0">Reminders</Card.Title>
                    <Button
                        className="add-button btn-fab"
                        variant="primary"
                        onClick={handleOpenModal}
                    >
                    <PlusCircle />
                    </Button>
                </div>
                <ListGroup variant="flush">
                    {reminders.length > 0 ? (
                        reminders.map((reminder) => (
                            <ListGroup.Item className="reminder-item" key={reminder._id}>
                                <div className="reminder-content">
                                    <span>{reminder.description}</span>
                                    <small className="text-muted">
                                        {/* A repeating reminder's date is the next time it rings. */}
                                        {isRepeating(reminder) && (
                                            <span className="reminder-repeat" title={`Repeats: ${repeatLabel(reminder.repeat).toLowerCase()}`}>
                                                <ArrowRepeat aria-hidden="true" /> {repeatLabel(reminder.repeat)} · next{" "}
                                            </span>
                                        )}
                                        {isPlace(reminder) ? `📍 At ${reminder.location.name}` : new Date(reminder.date).toLocaleString()}
                                    </small>
                                </div>
                            </ListGroup.Item>
                        ))
                    ) : (
                        <ListGroup.Item className="no-reminders">
                            No reminders available
                        </ListGroup.Item>
                    )}
                </ListGroup>
            </Card.Body>

            {/* Modal for Adding Reminders */}
            <Modal show={showModal} onHide={handleCloseModal} centered>
                <Modal.Header>
                    <Modal.Title>Add New Reminder</Modal.Title>
                </Modal.Header>
                <Modal.Body>
                    <Form>
                        <Form.Group controlId="formDescription">
                            <Form.Label>Description</Form.Label>
                            <Form.Control
                                type="text"
                                name="description"
                                value={newReminder.description}
                                onChange={handleChange}
                                placeholder="Enter reminder description"
                                className="form-control-lg"
                            />
                        </Form.Group>
                        <Form.Group controlId="formDate" className="mt-3">
                            <Form.Label>Date</Form.Label>
                            <Form.Control
                                type="date"
                                name="date"
                                value={newReminder.date}
                                onChange={handleChange}
                                className="form-control-lg"
                            />
                        </Form.Group>
                        <Form.Group controlId="formTime" className="mt-3">
                            <Form.Label>Time</Form.Label>
                            <Form.Control
                                type="time"
                                name="time"
                                value={newReminder.time}
                                onChange={handleChange}
                                className="form-control-lg"
                            />
                        </Form.Group>
                        <Form.Group controlId="formRepeat" className="mt-3">
                            <Form.Label>Repeat</Form.Label>
                            <Form.Control
                                as="select"
                                name="repeat"
                                value={newReminder.repeat}
                                onChange={handleChange}
                                className="form-control-lg"
                            >
                                {REPEAT_OPTIONS.map((o) => (
                                    <option key={o.id} value={o.id}>
                                        {o.label}
                                    </option>
                                ))}
                            </Form.Control>
                        </Form.Group>
                        {error && (
                            <p className="text-danger mt-3 mb-0" role="alert">
                                {error}
                            </p>
                        )}
                    </Form>
                </Modal.Body>
                <Modal.Footer>
                    <Button variant="secondary" onClick={handleCloseModal}>
                        Cancel
                    </Button>
                    <Button variant="primary" onClick={handleSubmit}>
                        Add
                    </Button>
                </Modal.Footer>
            </Modal>
        </Card>
    );
};

export default RemindersCard;
