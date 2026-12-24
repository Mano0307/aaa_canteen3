 import { Navigate, Route, Routes } from 'react-router-dom';
import { PublicLayout, RequireRole } from './components/Layouts';
import Landing, { CanteensPage } from './pages/Landing';
import { Login, Register } from './pages/Auth';
import Menu from './pages/Menu';
import GuestDashboard from './pages/GuestDashboard';
import { CartPage, Checkout, CustomerHome, MyOrders, Notifications, OrderView, Profile, TrackPage } from './pages/Customer';
import Counter from './pages/Counter';
import { CanteenOperations, Collection, Kitchen } from './pages/Kitchen';
import Admin, { Super } from './pages/Admin';
import { ContactPage, HelpPage } from './pages/Support';

export default function App() {
  return (
    <Routes>
      {/* Pages with the college header and top navigation */}
      <Route element={<PublicLayout />}>
        <Route path="/" element={<Landing />} />
        <Route path="/canteens" element={<CanteensPage />} />
        <Route path="/c/:canteenId" element={<Menu />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/orders/:id" element={<OrderView />} />
        <Route path="/track" element={<TrackPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/contact" element={<ContactPage />} />
      </Route>

      {/* Guest Dashboard routes */}
      <Route path="/guest/dashboard" element={<GuestDashboard />} />
      <Route path="/guest/dashboard/:canteenId" element={<GuestDashboard />} />

      {/* Full-screen sign-in and sign-up pages */}
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />

      <Route path="/home" element={<RequireRole roles={['STUDENT', 'TEACHER']}><CustomerHome /></RequireRole>} />
      <Route path="/orders" element={<RequireRole roles={['STUDENT', 'TEACHER']}><MyOrders /></RequireRole>} />
      <Route path="/notifications" element={<RequireRole><Notifications /></RequireRole>} />
      <Route path="/profile" element={<RequireRole><Profile /></RequireRole>} />
      <Route path="/counter" element={<RequireRole roles={['FOOD_COUNTER', 'COLLEGE_ADMIN']}><Counter /></RequireRole>} />
      <Route path="/operations" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'KITCHEN', 'COLLECTION', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><CanteenOperations /></RequireRole>} />
      <Route path="/kitchen" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'KITCHEN', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><Kitchen /></RequireRole>} />
      <Route path="/collect" element={<RequireRole roles={['CANTEEN_OPERATIONS', 'COLLECTION', 'FOOD_COUNTER', 'COLLEGE_ADMIN']}><Collection /></RequireRole>} />
      <Route path="/admin" element={<RequireRole roles={['COLLEGE_ADMIN']}><Admin /></RequireRole>} />
      <Route path="/super" element={<RequireRole roles={['SUPER_ADMIN']}><Super /></RequireRole>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}