import React from 'react';
import { Navbar, Container, Nav, NavDropdown } from "react-bootstrap";
import { Link, useHistory } from 'react-router-dom';
import { Archive, CloudCheck, CurrencyRupee, Grid, HouseDoor, PiggyBank } from "react-bootstrap-icons";
import { Spinner } from 'react-bootstrap';
import Icon from "./noteIcon.jpg";
import { Button, Avatar } from '@mui/material';
import { isAdmin } from "../marketdesk/AdminGate";
import { logout } from "../utils/logout";

const Header = (props) => {
    const history = useHistory();

    const handleLogout = () => logout(history);

    // nit-header: on phones with the bottom tab bar the navbar is hidden and this wrapper shrinks
    // to a status-bar spacer (MobileTabBar.css); Profile has the logout there. Pages whose controls
    // only live in the navbar (the stock screener's auto-reload) keep it: nit-header--keep.
    return (
        <div className={`nit-header${props.page === "stocks" ? " nit-header--keep" : ""}`} style={{ margin: "90px" }}>
            <Navbar className="navbar fixed-top navbar-expand navbar-dark bg-dark" expand="sm">
                <Container className="m-auto">
                    <Navbar.Brand>
                        <Link to="/home">
                            <img src={Icon} style={{ width: "20px", paddingBottom: "2px" }} alt="NoteIt Logo" /> NoteIt
                        </Link>
                    </Navbar.Brand>
                    {props.user && <>
                        <Navbar.Toggle aria-controls="navbarScroll" />
                        <Navbar.Collapse id="navbarScroll" className="justify-content-end">
                            <Nav className="mr-auto">
                                {props.loading && <Nav.Link className="icon-spacing"><Spinner animation="border" size="sm" /></Nav.Link>}
                                {!props.loading && <Nav.Link onClick={props.fetchNotes} className="icon-spacing"><CloudCheck size={23} /></Nav.Link>}
                                {/* nit-tabbar-dup: hidden on phones, where the bottom tab bar has these (MobileTabBar.css). */}
                                {props.page === "notes" ?
                                    <Nav.Link as={Link} to="/archived" className="icon-spacing"><Archive size={23} /></Nav.Link> :
                                    <Nav.Link as={Link} to="/notesv2" className="icon-spacing nit-tabbar-dup"><Grid size={23} /></Nav.Link>
                                }
                                {props.page !== "home" && <Nav.Link as={Link} to="/home" className="icon-spacing nit-tabbar-dup" title="Home"><HouseDoor size={23} /></Nav.Link>}
                                <Nav.Link as={Link} to="/stock/portfolio" className="icon-spacing nit-tabbar-dup"><PiggyBank size={23} /></Nav.Link>
                                <Nav.Link as={Link} to="/expensetracker" className="icon-spacing nit-tabbar-dup"><CurrencyRupee size={23} /></Nav.Link>

                                <NavDropdown
                                    title={
                                        <Avatar
                                            sx={{ width: 33, height: 33 }}
                                            alt={props.user.name}
                                            src={props.user.pic}
                                        />
                                    }
                                    id="basic-nav-dropdown"
                                    className="no-arrow dropdown-left"
                                    align="end"
                                >
                                    <NavDropdown.Item as={Link} to="/profile">Profile</NavDropdown.Item>
                                    <NavDropdown.Item as={Link} to="/discover">Discover</NavDropdown.Item>
                                    <NavDropdown.Item as={Link} to="/agents">Agents</NavDropdown.Item>
                                    <NavDropdown.Item as={Link} to="/apps">My apps</NavDropdown.Item>
                                    {/* MarketDesk is owner-only; the server 403s for anyone else. */}
                                    {isAdmin(props.user) && (
                                        <NavDropdown.Item as={Link} to="/marketdesk">MarketDesk</NavDropdown.Item>
                                    )}
                                    <NavDropdown.Divider />
                                    <NavDropdown.Item onClick={handleLogout}>Logout</NavDropdown.Item>
                                </NavDropdown>
                            </Nav>
                        </Navbar.Collapse>
                    </>}

                    <Nav className="mr-auto">
                        {props.page === "stocks" && <>
                            {props.loading && <Nav.Link><Spinner animation="border" size="sm" /></Nav.Link>}
                            {!props.loading && <Nav.Link onClick={props.fetchSummary} className="icon-spacing"><CloudCheck size={23} /></Nav.Link>}
                            <Button variant="contained" color="primary" onClick={props.handleAutoReloadToggle}>
                                {props.autoReload ? 'Stop Auto-Reload' : 'Start Auto-Reload'}
                            </Button>
                        </>}
                    </Nav>
                </Container>
            </Navbar>
        </div>
    );
};

export default Header;
