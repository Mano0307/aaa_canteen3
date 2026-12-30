  import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './state';
import { DashboardLayout, PublicLayout, RequireRole } from './components/Layouts';
import Landing, { CanteensPage } from './pages/Landing';
import { Login, Register } from './pages/Auth';
import Menu from './pages/Menu';
import { CartPage, Checkout, CustomerHome, MyOrders, OrderView } from './pages/Customer';
import TrackPage from './pages/TrackOrder';
import GuestCheckout from './pages/GuestCheckout';
import GuestTrack from './pages/GuestTrack';
import StaffPickup from './pages/StaffPickup';
import Feedback from './pages/Feedback';
import Profile from './pages/Profile';
import { NotificationsPage as Notifications } from './pages/NotificationsPage';
import Counter from './pages/Counter';
import { CanteenOperations, Collection, Kitchen } from './pages/Kitchen';
import Admin, { Super } from './pages/Admin';
import { ContactPage, HelpPage } from './pages/Support';

function CheckoutRoute() {
  const { user } = useAuth();
  return user ? <Checkout /> : <GuestCheckout />;
}

export default function App() {
  return (
    <Routes>
      {/* Public pages: visitors, the menu, cart and checkout */}
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Landing />} />
        <Route path="/canteens" element={<CanteensPage />} />
        <Route path="/c/:canteenId" element={<Menu />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<CheckoutRoute />} />
        <Route path="/guest/checkout" element={<GuestCheckout />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/track/:slug" element={<GuestTrack />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/contact" element={<ContactPage />} />
      </Route>

      {/* Full-screen sign-in and sign-up pages */}
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />

      {/* Every signed-in page uses the dashboard frame */}
      <Route element={<DashboardLayout />}>
        <Route path="/orders/:id" element={<OrderView />} />
        <Route path="/home" element={<RequireRole roles={['STUDENT', 'TEACHER', 'GUEST']}><CustomerHome /></RequireRole>} />
        <Route path="/orders" element={<RequireRole roles={['STUDENT', 'TEACHER', 'GUEST']}><MyOrders /></RequireRole>} />
        <Route path="/feedback/:id" element={<RequireRole roles={['STUDENT', 'TEACHER', 'GUEST']}><Feedback /></RequireRole>} />
        <Route path="/notifications" element={<RequireRole><Notifications /></RequireRole>} />
        <Route path="/profile" element={<RequireRole><Profile /></RequireRole>} />
        <Route path="/counter" element={<RequireRole roles={['FOOD_COUNTER', 'COLLEGE_ADMIN']}><Counter /></RequireRole>} />
        <Route path="/operations" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><CanteenOperations /></RequireRole>} />
        <Route path="/kitchen" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'KITCHEN', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><Kitchen /></RequireRole>} />
        <Route path="/collect" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'COLLECTION', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><Collection /></RequireRole>} />
        <Route path="/staff/pickup" element={<RequireRole roles={['FOOD_COUNTER', 'CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'COLLEGE_ADMIN']}><StaffPickup /></RequireRole>} />
        <Route path="/admin" element={<RequireRole roles={['COLLEGE_ADMIN']}><Admin /></RequireRole>} />
        <Route path="/super" element={<RequireRole roles={['SUPER_ADMIN']}><Super /></RequireRole>} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}