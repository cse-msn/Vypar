import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { storeApi, loadRazorpay, openRazorpay, type RazorpayPayment, type StoreOrder } from '../lib/storeApi';
import { useStoreAuth } from '../StoreAuthContext';
import { getApiError } from '@/lib/api';
import { formatCurrency, formatDate } from '@/lib/format';

export default function Orders() {
  const { customer, loading } = useStoreAuth();
  const navigate = useNavigate();
  const [orders, setOrders] = useState<StoreOrder[]>([]);
  const [busy, setBusy] = useState(true);
  const [payingId, setPayingId] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !customer) navigate('/shop/login?next=/shop/orders');
  }, [loading, customer, navigate]);

  const load = () =>
    storeApi.get('/orders').then((r) => setOrders(r.data.data as StoreOrder[])).finally(() => setBusy(false));

  useEffect(() => {
    if (!customer) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer]);

  // Retry payment for an unpaid online order (reuses the original Razorpay order).
  const pay = async (o: StoreOrder) => {
    setPayingId(o._id);
    try {
      if (!(await loadRazorpay())) throw new Error('Could not load the payment window. Please try again.');
      const r = await storeApi.post(`/orders/${o._id}/pay`);
      const payment = r.data.payment as RazorpayPayment;
      openRazorpay({
        key: payment.keyId,
        amount: payment.amount,
        currency: payment.currency,
        order_id: payment.razorpayOrderId,
        name: 'MNM Fashion',
        description: `Order ${o.orderNumber}`,
        prefill: { name: customer?.name, contact: customer?.phone },
        theme: { color: '#A61E57' },
        handler: async (resp) => {
          try {
            await storeApi.post(`/orders/${o._id}/verify`, {
              razorpayPaymentId: resp.razorpay_payment_id,
              razorpaySignature: resp.razorpay_signature,
            });
            toast.success(`Payment successful — order ${o.orderNumber} confirmed!`);
          } catch (err) {
            toast.error(getApiError(err).message);
          } finally {
            setPayingId(null);
            load();
          }
        },
        modal: { ondismiss: () => setPayingId(null) },
      });
    } catch (err) {
      toast.error(err instanceof Error && !('response' in err) ? err.message : getApiError(err).message);
      setPayingId(null);
    }
  };

  if (busy) return <div className="h-40 animate-pulse rounded-xl bg-gray-100" />;

  if (orders.length === 0) {
    return (
      <div className="py-20 text-center">
        <p className="text-gray-500">No orders yet.</p>
        <Link to="/shop" className="mt-3 inline-block rounded-lg bg-[#A61E57] px-5 py-2 font-medium text-white">Start shopping</Link>
      </div>
    );
  }

  return (
    <div>
      <h1 className="mb-4 text-2xl font-bold">My orders</h1>
      <div className="space-y-3">
        {orders.map((o) => (
          <div key={o._id} className="rounded-xl border bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">{o.orderNumber}</p>
                <p className="text-xs text-gray-500">{formatDate(o.placedAt || o.createdAt)}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium capitalize text-amber-800">{o.status}</span>
                <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium uppercase text-gray-600">{o.paymentMethod}</span>
              </div>
            </div>
            <div className="mt-2 text-sm text-gray-600">
              {o.items.map((i, idx) => (
                <span key={idx}>{i.productName} ({i.color}/{i.size}) ×{i.quantity}{idx < o.items.length - 1 ? ', ' : ''}</span>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-end gap-3">
              {o.paymentMethod === 'online' && o.paymentStatus !== 'paid' && o.status !== 'cancelled' && (
                <button
                  onClick={() => pay(o)}
                  disabled={payingId !== null}
                  className="rounded-lg bg-[#A61E57] px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {payingId === o._id ? 'Please wait…' : 'Pay now'}
                </button>
              )}
              <span className="font-semibold text-[#A61E57]">{formatCurrency(o.total)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
