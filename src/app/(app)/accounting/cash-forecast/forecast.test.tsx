// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Forecast } from './forecast';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/app/dashboard/ui', () => ({ api }));
vi.mock('@/app/dashboard/branch-switcher', () => ({ BRANCH_CHANGED_EVENT: 'switch' }));
vi.mock('@/components/money/money-context', () => ({ useMoney: () => ({ unit:'rial', unitLabel:'ریال' }) }));
vi.mock('@/app/dashboard/jalali-date-picker', () => ({
  JalaliDatePicker: ({ timeZone }: {timeZone:string}) => <button>{timeZone}</button>,
}));
const day = '2026-12-26';
const report = { ok:true, data:{ asOf:day, branch:'b1', zone:'Asia/Dubai', opening:'0', minimum:'-1', minimumDate:day,
  daily:[{date:day,inflow:'0',outflow:'1',balance:'-1'}],
  items:[{id:'ap:1',amount:'1',direction:'out',label:'bill',href:'/accounting/entries',promise:day,due:day,expected:day,included:true}],
} };
afterEach(()=>{ cleanup(); api.mockReset(); });

it('keeps deficits visible without exposing edits to viewers',async()=>{
  api.mockResolvedValue(report);
  render(<Forecast canEdit={false} />);
  expect((await screen.findByText(/کسری:/)).className).toContain('--v18-danger');
  expect(screen.queryByText('حذف وعده')).toBeNull();
  expect(screen.queryByRole('button',{name:'Asia/Dubai'})).toBeNull();
  window.dispatchEvent(new Event('switch'));
  await waitFor(()=>expect(api).toHaveBeenCalledTimes(2));
});
it.each([
  [403,'forbidden','اجازهٔ ثبت وعده',2],
  [409,'stale_plan','اطلاعات تغییر کرده',3],
  [409,'branch_changed','شعبه تغییر کرده',3],
] as const)('reports %s %s and refreshes conflicts',async(status,error,message,count)=>{
  api.mockResolvedValueOnce(report).mockResolvedValueOnce({ok:false,status,data:{error}}).mockResolvedValue(report);
  render(<Forecast canEdit />);
  await screen.findByRole('button',{name:'Asia/Dubai'});
  fireEvent.click(screen.getByText('حذف وعده'));
  await screen.findByText(new RegExp(message));
  await screen.findByText('bill');
  expect(api).toHaveBeenCalledTimes(count);
});

it('scopes page tokens for both shells and names its pending state',async()=>{
  api.mockReturnValue(new Promise(()=>{}));
  const { container } = render(<Forecast canEdit={false} />);
  expect(container.querySelector('.v18-surface-root .v18-page-content')).not.toBeNull();
  const status = screen.getByRole('status',{name:'در حال بارگیری پیش‌بینی جریان نقدی'});
  expect(status.getAttribute('aria-busy')).toBe('true');
  expect(status.getAttribute('aria-live')).toBe('polite');
});
