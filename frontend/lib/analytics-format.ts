// Display helpers contain no fixture data; safe to use from client components.
const currency = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const count = new Intl.NumberFormat('en-IN');
export function reportValue(value: number, unit: 'currency' | 'count') {
  return unit === 'currency'
    ? currency.format(value / 100)
    : count.format(value);
}
