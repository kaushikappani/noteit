import './App.css';
import Landing from "./pages/Landingpage"
import { BrowserRouter, Route } from 'react-router-dom';
import Notes from './pages/Notes';
import Register from './pages/Register';
import Create from './pages/Create';
import Profile from './pages/Profile';
import confirm from "./pages/confirm"
import Archived from './pages/Archived';
import ForgotPassword from "./pages/ForgotPassword";
import PasswordReset from "./pages/PasswordReset";
import StockScreener from './pages/StockScreener';
import ExpenseTracker from './pages/ExpenseTracker';
import Portfolio from './pages/Portfolio';
import NotesV2 from './pages/NotesV2';
import AskAI from './pages/AskAI';
import McpLogin from './pages/McpLogin';
import TradeBook from './pages/TradeBook';
import ScreenerDashboard from './marketdesk/pages/ScreenerDashboard';
import CompanySnapshot from './marketdesk/pages/CompanySnapshot';
import EditionView from './marketdesk/pages/EditionView';
import MarketDeskSettings from './marketdesk/pages/MarketDeskSettings';
import Home from './pages/Home';
import Agents from './pages/Agents';
import MyApps from './pages/MyApps';
import MiniApp from './pages/MiniApp';
import Discover from './pages/Discover';
import DiscoverPages from './pages/DiscoverPages';
import MobileTabBar from './components/MobileTabBar';
import OfflineBanner from './components/OfflineBanner';
import AppLock from './components/AppLock';
import LocationReminders from './components/LocationReminders';
import ErrorBoundary from './components/ErrorBoundary';

// No state here: the inline `component={() => …}` routes below would remount their page on
// every re-render of App. The tab bar and the banner keep their own state.
function App() {
  return (
    <BrowserRouter>
      <ErrorBoundary>
      <main>

        <Route path="/" component={Landing} exact />
        <Route path="/home" component={Home} exact />
        <Route path="/notes" component={() => <Notes />} exact />
        <Route path="/notesv2" component={() => <NotesV2 />} exact />
        <Route path="/register" component={() => <Register />} exact />
        <Route path="/createnote" component={Create} exact />
        <Route path="/profile" component={Profile} exact />
        <Route path="/confirm/:id" component={confirm} exact />
        <Route path="/archived" component={Archived} exact />
        <Route path="/forgotpassword" component={ForgotPassword} exact />
        <Route path="/passwordreset/:id" component={PasswordReset} exact />
        <Route path="/stock/screener" component={StockScreener} exact />
        <Route path="/expensetracker" component={ExpenseTracker} exact />
        <Route path="/stock/portfolio" component={Portfolio} exact />
        <Route path="/genai" component={AskAI} exact />
        <Route path="/mcp-login" component={McpLogin} exact />
        <Route path="/tradebook" component={TradeBook} exact />
        <Route path="/agents" component={Agents} exact />
        <Route path="/apps" component={MyApps} exact />
        <Route path="/apps/:id" component={MiniApp} exact />
        <Route path="/discover/:id([a-f0-9]{24})?" component={Discover} exact />
        <Route path="/discover/pages" component={DiscoverPages} exact />

        {/* MarketDesk - admin-only AI market newspaper. Pages live under
            src/marketdesk/ so the feature can move out as one unit. */}
        <Route path="/marketdesk" component={ScreenerDashboard} exact />
        <Route path="/marketdesk/settings" component={MarketDeskSettings} exact />
        <Route path="/marketdesk/company/:symbol" component={CompanySnapshot} exact />
        <Route path="/marketdesk/edition/:date/:slot" component={EditionView} exact />
      </main>

      {/* App chrome on every route; each decides for itself when to show. */}
      <MobileTabBar />
      <OfflineBanner />
      {/* Rings place reminders while the app is open (web apps get no background location). */}
      <LocationReminders />
      {/* Opt-in fingerprint/face lock over all of the above (utils/appLock.js). */}
      <AppLock />
      </ErrorBoundary>
    </BrowserRouter>
  );
}

export default App;
