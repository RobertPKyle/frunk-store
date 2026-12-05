// Stripe's webhook: tells this site when a membership is paid for, changed
// or ended. Set it up in Stripe for the events below, with the signing secret
// in STRIPE_WEBHOOK_SECRET; locally, `stripe listen` forwards them.
//
// An event only says where to look. The subscription itself is asked for
// again (_members.js), so events that come late, twice or out of order do no
// harm. An error answers 500, and Stripe sends the event again later.

import { webhookEvent } from './_stripe.js';
import { activate, isLink, subscription } from './_members.js';

export const maxDuration = 30;

const answer = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });

export async function POST(request) {
  const event = webhookEvent(await request.text(), request.headers.get('stripe-signature'));
  if (!event) return answer(400, 'bad signature');
  const thing = event.data?.object;
  // the Stripe account may sell other things
  if (!thing?.metadata?.frunk_members) return answer(200, 'not ours');
  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        if (thing.subscription) {
          const link = thing.metadata.frunk_link;
          await activate(typeof thing.subscription === 'string' ? thing.subscription : thing.subscription.id, isLink(link) ? link : '');
        }
        break;
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await subscription(thing.id, true);
        break;
    }
    return answer(200, 'ok');
  } catch (e) {
    console.error(`stripe ${event.type}:`, e.message);
    return answer(500, 'try again');
  }
}
