import axios from "axios";

/* Calls for the Agents and My apps pages. Every one resolves to the response body. */
const config = { withCredentials: true, headers: { "Content-Type": "application/json" } };
const get = (url, params) => axios.get(url, { withCredentials: true, params }).then((r) => r.data);
const post = (url, body = {}) => axios.post(url, body, config).then((r) => r.data);
const put = (url, body) => axios.put(url, body, config).then((r) => r.data);
const del = (url) => axios.delete(url, { withCredentials: true }).then((r) => r.data);

const AGENT = "/api/agent";
export const getDesk = () => get(`${AGENT}/desk`);
export const getTask = (id) => get(`${AGENT}/tasks/${id}`);
export const addTask = (task) => post(`${AGENT}/tasks`, task);
export const editTask = (id, task) => put(`${AGENT}/tasks/${id}`, task);
export const requeueTask = (id) => post(`${AGENT}/tasks/${id}/requeue`);
export const cancelTask = (id) => post(`${AGENT}/tasks/${id}/cancel`);
export const deleteTask = (id) => del(`${AGENT}/tasks/${id}`);
export const answerQuestion = (id, answer) => post(`${AGENT}/questions/${id}/answer`, answer);
export const getMemories = () => get(`${AGENT}/memories`);
export const addMemory = (memory) => post(`${AGENT}/memories`, memory);
export const editMemory = (id, memory) => put(`${AGENT}/memories/${id}`, memory);
export const deleteMemory = (id) => del(`${AGENT}/memories/${id}`);
export const getRules = () => get(`${AGENT}/rules`);
export const saveRules = (rules) => put(`${AGENT}/rules`, { rules });
export const getActivity = () => get(`${AGENT}/activity`);

const APPS = "/api/apps";
export const getApps = () => get(APPS);
export const getApp = (id) => get(`${APPS}/${id}`);
export const createApp = (layout) => post(APPS, layout);
export const updateApp = (id, layout) => put(`${APPS}/${id}`, layout);
export const approveApp = (id, updatedAt) => post(`${APPS}/${id}/approve`, { updatedAt });
export const rejectApp = (id) => post(`${APPS}/${id}/reject`);
export const deleteApp = (id) => del(`${APPS}/${id}`);
export const getEntries = (id, params) => get(`${APPS}/${id}/entries`, params);
export const addEntry = (id, entry) => post(`${APPS}/${id}/entries`, entry);
export const editEntry = (id, entry, body) => put(`${APPS}/${id}/entries/${entry}`, body);
export const deleteEntry = (id, entry) => del(`${APPS}/${id}/entries/${entry}`);

export const isSignedOut = (e) => !!(e && e.response && e.response.status === 401);
