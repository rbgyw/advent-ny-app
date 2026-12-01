import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RegistrationForm from '../src/components/RegistrationForm.vue';
import SixteenthTaskScreen from '../src/components/SixteenthTaskScreen.vue';
import EighthTaskScreen from '../src/components/EighthTaskScreen.vue';
import { assignment } from './fixtures';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Live networking forbidden'); }));
});
const popup = { template: '<div><slot /></div>', methods: { showModal() {}, close() {} } };
const global = { stubs: { RouterLink: { template: '<a><slot /></a>' }, PopupDialog: popup } };
const props = { assignment: assignment(), day: 16, total: 25, loading: false, saving: false, error: null, saveError: null };

describe('email forms', () => {
  it('requires registration details and a valid email address', async () => {
    const view = mount(RegistrationForm, { props: { loading: false, error: null }, global });
    await view.get('#register-name').setValue('Тестовый пользователь');
    await view.get('#register-workplace').setValue('Другое');
    await view.get('#register-email').setValue('qa@example.org');
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toBeUndefined();
    expect(view.get('[role=alert]').text()).toContain('подтвердите согласие');
    await view.get('#register-consent').setValue(true);
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toBeUndefined();
    expect(view.get('[role=alert]').text()).toBe('Для участия в адвент-календаре необходимо использовать корпоративную почту @geropharm.com');
    await view.get('#register-email').setValue('qa@geropharm.com');
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toHaveLength(1);
    await view.get('#register-email').setValue('invalid@');
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toHaveLength(1);
    expect(view.get('[role=alert]').text()).toContain('корректный');
  });
  it('uses the confirmed account recipient and sends only the letter body', async () => {
    const recipientEmail = 'qa@example.org';
    const view = mount(SixteenthTaskScreen, { props: { ...props, recipientEmail }, global });
    expect(view.get<HTMLInputElement>('input[type=email]').element.value).toBe(recipientEmail);
    expect(view.get('input[type=email]').attributes()).toHaveProperty('readonly');
    expect(view.text()).toContain('Мой email');
    await view.get('textarea').setValue('Письмо в будущее');
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toEqual([['Письмо в будущее']]);
    expect(view.emitted('save')).toBeUndefined();
    await view.setProps({ recipientEmail: '' });
    await view.get('form').trigger('submit');
    expect(view.emitted('submit')).toHaveLength(1);
    expect(view.get('[role=alert]').text()).toContain('Подтвердите почту');
  });
  it('passes a syntactically valid gratitude recipient to the server', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const view = mount(EighthTaskScreen, { props: { ...props, day: 8, send }, global });
    await view.get('#gratitude-sender').setValue('Тестовый автор');
    await view.get('#gratitude-recipient').setValue('qa@example.org');
    await view.get('#gratitude-message').setValue('Спасибо!');
    await view.get('form').trigger('submit');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ anonymous: false, senderName: 'Тестовый автор', recipient: 'qa@example.org', message: 'Спасибо!' }, expect.any(String));
  });
});
