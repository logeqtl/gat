# Primeiro administrador do GAT

O cadastro público sempre cria perfis como user com status pending. Não existe caminho de cadastro para conceder a si mesmo privilégios administrativos.

1. Registre a conta que será a administradora inicial usando o formulário público.
2. Confirme o endereço de e-mail pelo link enviado pelo Supabase.
3. No Supabase Dashboard, abra SQL Editor.
4. Substitua ADMIN_EMAIL_AQUI pelo e-mail exato da conta e execute:

~~~sql
update public.profiles
set role = 'admin',
    approval_status = 'approved',
    approved_at = now(),
    approved_by = null,
    updated_at = now()
where lower(email) = lower('ADMIN_EMAIL_AQUI');
~~~

5. Confira que exatamente uma linha foi atualizada.
6. Entre na aplicação com esse usuário. O botão ACESSOS aparecerá no topo e permitirá aprovar ou recusar solicitações.

## E-mails
- Habilite confirmação de e-mail em Authentication > Sign In / Providers > Email.
- Configure um SMTP próprio em Authentication > SMTP Settings para entregar confirmações fora dos limites do remetente padrão.
- Para os e-mails de aprovação/recusa, adicione RESEND_API_KEY e RESEND_FROM_EMAIL em Edge Functions > Secrets.
- RESEND_FROM_EMAIL deve ser um remetente verificado no Resend, por exemplo GAT <acesso@seudominio.com.br>.

Não coloque senhas, chaves secretas ou service-role keys no GitHub.
