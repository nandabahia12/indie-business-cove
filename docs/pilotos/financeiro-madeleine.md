# Piloto interno do financeiro Madeleine

O piloto usa uma organização e oportunidades fictícias. O pacote de teste de R$ 2.700 reproduz o ensaio de validação do Madeleine, com 6 horas de cobertura, três entregáveis iniciais e três custos diretos. Assinatura, recebimentos e pagamentos são registros internos de simulação.

## Ativação em homologação

1. Use um Supabase de homologação com o esquema-base do aplicativo já instalado. A migration do piloto é aditiva e depende de organizações, permissões e CRM existentes.
2. Aplique `supabase/migrations/20261213000000_financeiro_madeleine.sql` nesse banco. A lista de organizações autorizadas começa vazia.
3. Habilite o módulo Financeiro para uma organização de teste. Como administrador do banco de homologação, inclua apenas o UUID dessa organização na lista do piloto.

```sql
insert into public.financeiro_madeleine_pilot_orgs (organization_id)
values ('<uuid-da-organização-fictícia>')
on conflict (organization_id) do nothing;
```

4. Inicie o app conectado a esse banco e com `VITE_FINANCEIRO_PILOTO=true`. Use um membro com as permissões Financeiro e CRM necessárias para testar o percurso completo.

## Roteiro de revisão

1. No CRM, crie um contato e uma oportunidade fictícios. Marque a oportunidade como ganha.
2. Em **Financeiro**, inicie um Madeleine com uma data fictícia anterior à data do teste. Confira o sinal de R$ 810 com vencimento 30 dias antes do evento e o saldo de R$ 1.890 com vencimento no dia anterior.
3. Registre a assinatura simulada. Receba R$ 400 do sinal, confira os R$ 410 pendentes e conclua com mais R$ 410. A reserva aparece após assinatura e sinal completo. Receba os R$ 1.890 do saldo.
4. Confirme e pague os custos de transporte (R$ 180), locação (R$ 120) e edição terceirizada (R$ 260). Confira R$ 560 pagos e movimentação líquida de R$ 2.140.
5. Conclua os três entregáveis com datas coerentes com o evento. Confira o resultado gerencial de R$ 2.140, que usa o valor contratado e os custos diretos confirmados. Inclua um entregável extra e confira que a apuração volta a ficar pendente até concluí-lo.
6. Estorne um recebimento com motivo e verifique o histórico, o valor pendente e a movimentação líquida. Reabra a oportunidade no CRM e confira a indicação de resultado em revisão.

A movimentação líquida é calculada a partir dos recebimentos e pagamentos registrados no piloto. A ficha apresenta o resultado gerencial do trabalho separadamente. A migration protege os vínculos entre organizações, e as RPCs mantêm o histórico de operações, inclusive estornos, com autoria.

A suíte do projeto usa `npm test`. O arquivo `src/test/tenant-isolation.integration.test.ts` usa as credenciais de teste descritas no próprio arquivo e deve ser executado exclusivamente contra a homologação.
