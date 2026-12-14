# Renovação limitada de miniaturas

## Situação

Preparação local de 08/12/2026, desativada por padrão. Sem cron configurado,
deploy, credencial real aberta ou alteração no banco remoto nesta etapa.
O diagnóstico público confirmou que miniaturas antigas eram omitidas pelo prazo
local de sete dias, mesmo com duas imagens YouTube ainda disponíveis na CDN.
O vídeo recente mantinha miniatura válida. A ferramenta anterior de renovação
atendia somente ao emulador; a entrada publicada não a executava.

## Funcionamento preparado

- `CLIPZONE_THUMBNAILS_ENABLED` precisa ser exatamente `true` no evento agendado.
  Sem essa configuração, não existe renovação automática. Nenhuma rota HTTP nova.
- Modo exclusivo: recusa sobreposição com jobs gerais, ranking ou piloto do ranking.
  A nova rotina não usa IA, ranking, retenção de curtidas ou moderação automática.
- Cada execução admitida lê até cinco candidatos, projetando apenas seis campos,
  e verifica no máximo um vídeo com o adaptador oficial já existente. O cursor
  avança somente até os registros processados; candidatos seguintes não se perdem.
- Estado privado em `maintenanceState/thumbnails`: cursor, bloqueio de execução,
  próxima janela, contador diário, espera do TikTok e até 30 esperas por vídeo.
  Não contém chaves, imagens, corpos de resposta ou URLs assinadas.
- Intervalo mínimo de 15 minutos e teto de 96 execuções admitidas por dia UTC.
  Bloqueio de execução de dois minutos, transporte agregado de 60 segundos e
  orçamento de 24 chamadas externas, com reserva para rollback.
- URLs normais são elegíveis a renovação nas últimas 24 horas dos sete dias.
  Para prazos menores, antecipa-se um quarto da duração, evitando revalidar
  imediatamente uma URL assinada curta que acabou de ser obtida.
- Validações de URL, domínio, identidade e metadados oficiais continuam iguais.
  Uma imagem nova só entra se a fonte confirmar existência e fornecer URL válida.
  Não existe download/proxy de imagens nem extração de frames.
- A transação relê o vídeo e impede sobrescrever remoção, mudança de identidade,
  jogo ou miniatura concorrente. Sucesso grava miniatura e cursor atomicamente;
  `getMany` reutiliza a leitura conjunta já suportada pelo armazenamento.
- Título, canal, datas de publicação, jogo, comentários, curtidas e status não são
  recalculados nem alterados. Apenas o campo opcional `thumbnail` e o estado
  operacional dedicado podem ser gravados.
- Falha preserva imagem ainda válida. Metadados já vencidos podem ser descartados,
  mantendo o fallback capa do jogo → Clipper. A espera por vídeo é de seis horas.
  HTTP 429 do TikTok bloqueia novas consultas de manutenção dessa fonte por pelo
  menos uma hora; `Retry-After` maior é respeitado entre execuções/isolates.
- Falhas de transporte ou quota encerram a execução; não existe loop de repetição.
  O teto global continua aplicável. As esperas por vídeo têm memória limitada;
  acima de 30 falhas distintas, as mais antigas podem ser substituídas.

## Consumo e limites

Para eventual cron de 15 minutos, sem conflitos/retentativas, estimativa máxima
normal de até cerca de 768 leituras de documentos e 288 gravações por dia
(96 execuções × até 8 leituras/3 gravações). Queries vazias também podem ter
cobrança mínima de leitura. O valor não é medição de faturamento: retentativas de
transação e entregas duplicadas podem acrescentar leituras, ainda limitadas pelo
orçamento de transporte de cada execução. O scan antigo de 30 itens, usado por
outras ferramentas, permanece inalterado.

Até 96 verificações de vídeos/dia. YouTube/TikTok normalmente usam uma consulta
por verificação; Twitch pode exigir também autenticação da aplicação. Uma
verificação não equivale necessariamente a uma chamada externa. Falhas e respostas
sem thumbnail continuam possíveis: não se garante imagem para todo vídeo.

Nenhum plano ou serviço pago foi acrescentado. A margem real de Spark/Workers e
das APIs precisa ser reconferida antes de uma ativação. Um único candidato por
janela significa recuperação gradual: 15 imagens vencidas podem exigir cerca de
3h45, além de indisponibilidades da fonte e registros ignorados no percurso.
Com maior acervo, a volta completa do cursor demora mais. URLs assinadas muito
curtas podem vencer antes da próxima passagem; fallback continua necessário.

## Validação e próximo passo

Testes em `tests/thumbnail-maintenance.test.mjs` cobrem expiração, renovação
antecipada, URL assinada inválida, falhas/429, concorrência, lease, cursor, limites,
ordem de propriedades Firestore, protocolo REST e separação dos outros jobs.
Os testes não acessam dados reais: usam chaves e respostas sintéticas.

O laboratório workerd mede médias de CPU do processo local, incluindo overhead do
runtime, em rodadas com aplicação nova ou reaproveitada. Isso não certifica CPU
cobrada, percentis nem inicialização de um isolate novo no edge. A Cloudflare
documenta 10 ms por cron no Workers Free; será necessário piloto remoto autorizado
com coleta de CPU, erros `exceededCpu`/1102 e estratégia de desligamento antes de
considerar a renovação automática validada em produção.

Antes do piloto: conferir planos, margem, versão de rollback, artefato congelado,
credenciais existentes e ausência de cron/jobs/ranking inesperados. Apresentar
limites e obter autorização específica. Nenhuma ativação decorre deste documento.
Desligamento proposto: retirar o cron e desativar somente a flag dedicada, sem
excluir vídeos ou seus dados. Ambos são mudanças remotas separadamente autorizadas.

Referências: [política original](etapa-7-5-7-a.md),
[limites Workers](https://developers.cloudflare.com/workers/platform/limits/),
[expiração de capas TikTok](https://developers.tiktok.com/docs/en/display-api-get-started).

## Medições locais da preparação

Médias por rodada de 30 execuções em workerd local, páginas de cinco candidatos.
Aplicação nova inclui criação do signer/RSA; não é um isolate novo no edge.
Não são percentis nem CPU faturada.

| Caminho | Aplicação nova (ms) | Reaproveitada (ms) |
| --- | ---: | ---: |
| YouTube | 8.85–10.42 | 5.73–8.85 |
| Twitch | 8.33–9.90 | 5.21–5.73 |
| TikTok429 | 7.81–8.33 | 4.69–5.73 |
| fresh | 6.77–8.85 | 4.69–5.73 |
| expiredFailure | 9.90–12.50 | 7.29–8.33 |

Algumas rodadas ultrapassaram 10 ms. Há redução comprovada de chamadas REST,
mas não existe margem de CPU garantida para Workers Free. A correção posterior de
retry transacional foi coberta por regressão REST. Uma coleta real no pacote final
continua obrigatória antes de aprovar ativação contínua; os ensaios locais não a
substituem. Nenhum erro 1102 real foi consultado ou descartado nesta preparação.


## Piloto remoto preparado (ainda não executado)

A preparação do piloto limita a janela de início a dez minutos e exige
`maximumStarts: 1`. O cron temporário proposto é por minuto para colher o primeiro
evento, mas o bloqueio durável de quinze minutos permite somente uma execução
admitida nessa janela. Duplicatas, reinícios e virada do dia não reiniciam esse
intervalo. Eventos fora da janela, atrasados mais de90segundos, inválidos ou com
horário futuro são rejeitados antes de construir a aplicação ou acessar o banco.
A flag isolada do piloto não habilita jobs gerais nem ranking.

Uma execução poderá renovar no máximo uma miniatura de vídeo publicado, descartar
somente metadados de imagem já vencidos se a fonte falhar e gravar o controle
operacional dedicado. A coleta guardará apenas métricas/status permitidos de
eventos cron, sem corpos, cabeçalhos, tokens, URLs assinadas ou dados de visitantes.
CPU ausente, acima do limite acordado, erro1102/exceededCpu, exceção ou estado
inconclusivo não serão tratados como aprovação. Não haverá nova tentativa da
mesma janela. Aprovar esse piloto não aprova ativação contínua.

Após a primeira observação, a proposta é remover o cron e restaurar o pacote
corrigido de recuperação, com a manutenção desligada. Ele preserva as correções
de dependências e os assets reconstruídos; não deve restaurar os arquivos antigos
que antecedem a revisão de segurança. Mesmo que a limpeza seja interrompida, a
expiração da janela
impede novos acessos de manutenção ao banco e provedores. A chamada já iniciada
continua sujeita ao orçamento e ao prazo de transporte da rotina. Foram preparados
um pacote de recuperação verificado e configurações em dry-run; os hashes e a
configuração desse pacote devem ser reconferidos na execução.

O pacote revisado contém44assets reconstruídos com React Router7.18.7, conferidos
por SHA256 contra o build local. Trinta coincidem com o pacote publicado usado
como referência; os demais são novos ou alterados. Não reutilizar os bundles
antigos para preservar nomes, pois isso descartaria a correção de segurança.
O bundle da API permanece idêntico ao candidato anterior do piloto, e o pacote
de recuperação usa esse mesmo bundle com a manutenção desligada. As provas locais
do artefato congelado passaram para manutenção desligada, recuperação, janela
expirada e execução simulada única, inclusive entrega duplicada, além dos dois
dry-runs. Essas provas não certificam a CPU no edge nem substituem o teste real.
Versão ativa, referências dos segredos, cron vazio, planos e margem das quotas
continuam sujeitos à conferência autenticada e à aprovação específica antes de
qualquer operação remota. Nenhum comando de ativação foi executado nesta etapa.


## Resultado do piloto controlado de 09/12/2026

A única execução observada renovou uma miniatura, examinando cinco candidatos,
com sete chamadas externas contabilizadas pela rotina. A telemetria registrou
13 ms de CPU e 2.782 ms de duração total, com `outcome: ok` e nenhuma exceção.
O resultado funcional passou, mas ultrapassou a meta preventiva de 10 ms;
por isso o piloto foi encerrado sem repetição. Essa única amostra não distingue
inicialização a frio nem demonstra ultrapassagens recorrentes. Não foi feita
inspeção de corpos de erro 1102; a chamada observada não teve `exceededCpu`.

O cron foi removido e a recuperação corrigida foi publicada com a manutenção
inteiramente desligada, configuração temporária ausente e as nove referências
de segredos preservadas. Os43assets públicos conferiram por SHA256. A renovação
contínua permanece não aprovada: o próximo passo é investigar localmente o custo
de CPU antes de propor outro teste remoto. As demais miniaturas não foram
renovadas em lote por esse piloto.


## JWT direto para miniaturas: opção desligada por padrão

A opção `CLIPZONE_THUMBNAILS_AUTH=jwt` seleciona uma credencial RS256 com público
fixo `https://firestore.googleapis.com/` somente para a rotina de miniaturas.
Ela não habilita a rotina nem cria cron. Ausência da opção ou valor `oauth`
mantém o fluxo atual. Um valor inválido desabilita a manutenção antes de qualquer
acesso; as rotas HTTP, o login Google e o TOTP mantêm o fluxo existente.

A assinatura usa a mesma chave fornecida ao servidor e respeita validade máxima
de uma hora, renovação antecipada, controle de relógio e cache privado. Não há
fallback automático para OAuth se o Firestore rejeitar a credencial. Nenhuma
conta, permissão IAM, segredo adicional ou dependência foi criada. O mecanismo é
[documentado pelo Google](https://developers.google.com/identity/protocols/oauth2/service-account#jwt-auth).

Ensaios locais do código implementado fizeram seis chamadas externas simuladas
em vez de sete na primeira execução. A média de CPU do processo workerd foi
7,03 ms com aplicação nova; com reaproveitamento, 5,86–6,64 ms. São medidas locais,
com chave sintética, e aplicação nova não significa isolate frio no edge.
A aceitação pelo Google real foi confirmada em09/12/2026: uma única leitura
mascarada do campo `version` do controle de manutenção retornou HTTP200, sem troca
OAuth, gravações ou exibição de credenciais. Isso valida a autenticação com a
conta de serviço existente; não mede a CPU do Worker.

No piloto único autorizado de 09/12/2026, a opção JWT renovou uma miniatura,
examinando cinco candidatos e usando seis chamadas externas. A telemetria
registrou 28 ms de CPU e 3.238 ms de duração total, com `outcome: ok`, nenhuma
exceção e nenhum `exceededCpu` nesse evento. O resultado funcional passou,
mas a meta preventiva de 10 ms não foi atingida. A redução de uma chamada não
se traduziu em redução de CPU nessa amostra; comparar dois eventos isolados
não permite atribuir a diferença ao JWT, a inicialização a frio ou a uma
regressão recorrente.

O teste foi encerrado sem repetição. O cron foi removido e a recuperação
corrigida foi confirmada em 100% do tráfego, com manutenção desligada, opções
JWT/piloto ausentes, nove referências de segredos preservadas e os mesmos
44 assets. A renovação contínua permanece não aprovada. Outros provedores,
falhas e inicializações a frio não foram certificados por essa única amostra.

## Incidente da interface em modo demonstrativo — 09/12/2026

A conferência após o relato do proprietário confirmou que o pacote de assets
reconstruído para a revisão de dependências foi compilado sem `VITE_DATA_MODE=api`.
Nesse build, `usesFirestore` resultou em falso e a interface passou a exibir
fixtures locais: “A virada começou aqui”, “GG da vez” e datas relativas à abertura
da sessão. Esses exemplos não possuem miniaturas nem capas de jogos. O pacote
foi preservado nas recuperações dos pilotos; o cron desligado não corrige o modo
de compilação da interface. A conferência de hashes confirmou os bytes publicados,
mas não validou o modo funcional do build, uma lacuna no procedimento anterior.

Uma leitura do feed pela API pública retornou os quinze clipes reais esperados,
com datas persistidas e capas de jogos disponíveis; ela não prova a integridade
de toda a coleção. O modo demonstrativo publica somente no estado local da
sessão, portanto eventuais envios nesse modo não equivalem a cadastro remoto.
Não há evidência nessa consulta de que os registros reais tenham sido substituídos.

A correção preparada recompila os assets com `VITE_DATA_MODE=api`, verifica a
expressão no JavaScript final e mantém o bundle da API, configuração e manutenção
agendada sem mudanças. Build/tipos, 45 regressões focadas e dry-run passaram.
A inspeção visual local não foi concluída porque o navegador disponível não
alcançou o servidor loopback. A publicação corretiva foi autorizada e concluída em 09/12/2026. Os43assets
públicos verificáveis conferiram por SHA256, com as nove referências de segredos
preservadas e cron vazio. No navegador, o feed voltou aos15registros reais da
primeira página, com datas persistidas e sem o título demonstrativo. A miniatura
YouTube recente e as quatro capas IGDB seguintes carregaram; a ficha do jogo
carregou sua capa e voltou ao feed. A entrada administrativa abriu normalmente,
mas o login Google/TOTP e a sessão móvel/PWA não foram reconfirmados nesta coleta.
Os antigos pacotes com assets demonstrativos não devem ser reutilizados em
novos deploys ou rollbacks. A renovação periódica das miniaturas antigas permanece
como pendência separada e continua desligada.

## Executor Node e modelo GitHub Actions: preparação local

O executor dedicado reutiliza a manutenção, as transações REST, o OAuth e os
verificadores atuais. Não altera a API HTTP, a interface, a validade das imagens,
o ranking ou a autenticação administrativa. Mantém cinco candidatos por página,
no máximo uma tentativa de renovação por execução, intervalo mínimo de quinze
minutos, teto de96admissões/dia UTC, bloqueio durável e espera do TikTok. Há um
orçamento de24chamadas externas, com uma reservada para limpeza, sinal de prazo
de60segundos e watchdog de90segundos no processo. Esses contadores não equivalem
a leituras Firestore debitadas nem garantem que todas as URLs assinadas continuem
válidas entre rodadas.

`scripts/run-thumbnail-maintenance.mjs` exige opt-in, evento manual, repositório,
branch main e caminho do workflow exatos. Essas guardas previnem acionamento
acidental; a credencial do Google continua sendo a autoridade de acesso.
O processo recebe somente os valores necessários pelo ambiente, sem abrir
`.env`, JSON ou arquivos de chave. A proposta utiliza três Secrets: chave privada
de conta de serviço dedicada a revisar, segredo Twitch e chave YouTube; e duas
variáveis de identificação: e-mail da conta de serviço e Client ID Twitch.
Nenhuma conta foi criada, credencial real lida ou enviada ao GitHub nesta etapa.
A limitação de gravações a miniaturas e controle é do código, não uma garantia
de isolamento por campo no IAM. As permissões efetivas exigem revisão separada.

O [modelo de workflow](miniaturas-github-actions.example.yml) fica fora de
`.github/workflows`, com job desativado e flag falsa. Contém somente acionamento
manual, sem schedule; usa Node24 e ações já fixadas por SHA no CI existente,
sem instalar dependências, gerar artifacts ou realizar deploy. Apenas copiar o
modelo não aprova ativação, IAM, Secrets ou acesso remoto. OIDC não foi configurado:
o [guia Google](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines) consultado exige billing habilitado, incompatível com a condição
atual de preservar Spark sem faturamento.

A validação local cobre as três fontes simuladas, concorrência, repetição,
teto diário, falhas redigidas, bloqueio do CLI e TikTok429 com espera de duas horas.
O ensaio não certifica execução Linux/GitHub nem respostas reais dos provedores.
[Runners padrão de repositórios públicos são gratuitos](https://docs.github.com/en/billing/concepts/product-billing/github-actions); agendamentos podem atrasar
ou perder execuções e são [desativados após60dias sem atividade](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) no repositório.
Antes de propor periodicidade, é necessário avaliar quantidade de candidatos,
validade das URLs assinadas, margem de quotas e acompanhamento de falhas.
A próxima etapa exige aprovação específica de autenticação/permissões e de uma
execução real única; a preparação local não habilita esses acessos.

### Revisão de acesso de 09/12/2026

A consulta autenticada ao GitHub confirmou zero Secrets e variáveis no repositório
ou ambientes e zero colaboradores externos. O Actions aceita as duas ações
fixadas por SHA usadas no modelo, exige SHA completo e mantém o token padrão
com leitura de conteúdo/pacotes. Nenhuma dessas configurações foi alterada.
O commit `bb1c38e` passou no CI, incluindo testes, build, lint e auditorias;
isso não equivale a executar a manutenção real com credenciais no GitHub.

A identidade dedicada é `clipzone-thumbnails@clipzone-db02a.iam.gserviceaccount.com`,
criada em09/12/2026, com papel separado `clipzoneThumbnailsDatastore`. As permissões
concedidas são `datastore.databases.get` e `datastore.entities.get`, `list`,
`create` e `update`. A referência é a [tabela IAM do Firestore](https://docs.cloud.google.com/firestore/native/docs/security/iam):
as transações usam get; consultas usam get/list; o commit atual sem precondição
exists exige create/update. Não há necessidade de `datastore.entities.delete`:
a remoção de uma miniatura vencida atualiza o documento sem excluir o vídeo.
Essa proposta não restringe IAM a campos ou coleções; uma credencial comprometida
poderia ler ou alterar outros dados abrangidos pelo papel. A criação da identidade,
do papel e a concessão foram autorizadas e verificadas por nova leitura. As cinco
permissões conferiram, sem exclusão de documentos; os demais vínculos IAM foram
preservados, com controle de concorrência por etag. Nenhuma chave foi gerada,
nenhum Secret enviado ao GitHub, nem conteúdo Firestore ou site alterado nessa
operação. Isso não certifica autenticação ou transações reais dessa identidade:
chave privada, envio de Secrets e execução real continuam como etapas separadas.

### Teste manual autorizado de 11/12/2026

O proprietário cadastrou a chave da identidade dedicada, o segredo Twitch e a
chave YouTube nos Secrets do GitHub; e-mail e Client ID estão em Variables.
Os nomes foram conferidos, mas isso ainda não comprova autenticação real.
O Client ID também foi cadastrado como Secret adicional, que não é utilizado.

A publicação do workflow manual e uma única execução real foram autorizadas,
condicionadas à conferência de Free/Spark e margem de quota. O workflow exige
confirmação explícita, main e evento manual; o checkout fixa o código testado
em `bb1c38e`. Não tem schedule, instalação de dependências ou deploy do site.
Os limites e a espera dos provedores permanecem os do executor descrito acima.
A execução pode atualizar os metadados da miniatura e o controle dedicado no
Firestore. Não altera conteúdo primário, ranking, comentários ou autenticação.
A [execução única no GitHub](https://github.com/rafaelcpalhano/project-site-shorts/actions/runs/48888515254)
concluiu com sucesso em 11/12/2026, às 19h23 de Brasília: cinco candidatos
examinados, uma tentativa, uma miniatura renovada, zero indisponibilidades,
zero conflitos e sete chamadas externas contabilizadas. A duração total do
workflow foi de 28 segundos, incluindo preparação; não é uma medida de CPU
nem uma contagem de leituras Firestore debitadas. Houve somente a tentativa 1,
sem repetição. Isso comprova uma renovação com a identidade dedicada no runner
Linux; não certifica todas as plataformas nem a continuidade de uma rotina.

O CI do commit de ativação passou em testes, build, lint e auditorias. A suíte
local passou em 973 testes; a primeira rodada restrita havia falhado ao gravar
temporários do Vite, sendo repetida com a permissão necessária, sem mudança no
código da aplicação. Antes do disparo, os painéis confirmaram Spark e Workers
Free com margem de quota; os contadores podem atrasar. Após o teste, as duas
primeiras páginas do feed carregaram, incluindo imagens originais, capas de
jogos e o placeholder previsto. O vídeo específico renovado não foi identificado
independentemente nessa inspeção. Não houve deploy, mudança de plano ou schedule.
Novas amostras reais e ativação periódica continuam dependendo de aprovação.

### Preparação dos testes por plataforma e da cadência

A próxima sonda manual consulta uma amostra Twitch e uma TikTok previamente
indicadas pelo proprietário. Reutiliza os validadores atuais, aceita somente
os dois vídeos fixados e limita a rede a uma autenticação Twitch, uma consulta
de clipe e uma consulta oEmbed TikTok, sem retries. Não recebe a chave Google
nem a chave YouTube, não acessa o Firestore e não baixa imagens. Informa apenas
existência, status HTTP, validade técnica e prazo da miniatura; não expõe URLs
assinadas, tokens, título, canal ou respostas dos provedores. Uma resposta 429
encerra a consulta e informa a espera; não deve ser repetida antes desse prazo.
Isso testa obtenção de metadados no runner, sem renovar a ficha persistida nem
comprovar reprodução ou carregamento visual de todas as imagens.

O modelo `miniaturas-automaticas.example.yml` permanece em docs, com job e
flags desativados. Propõe os minutos UTC 7, 22, 37 e 52 de cada hora, mantendo
uma tentativa por execução, cinco candidatos por página e os limites atuais.
O CLI preparado exige um opt-in separado e o cron exato para aceitar eventos
agendados. O workflow de manutenção já publicado permanece somente manual e
fixado no executor anterior; estas mudanças locais não ativam uma rotina.

Simulações de 48 horas, sem rede ou credenciais reais, partiram de miniaturas
ausentes e alternaram as três plataformas com verificações sempre disponíveis:

| Vídeos | Validade simulada TikTok | Primeiro ciclo de consultas | Capas TikTok válidas no segundo dia |
| --- | --- | --- | --- |
| 10 | 1 hora | 2h15 | 100% nos pontos amostrados |
| 30 | 1 hora | 7h15 | 40% nos pontos amostrados |
| 30 | 6 horas | 7h15 | 100% nos pontos amostrados |
| 100 | 1 hora | 24h45 | média de 11,4%; mínimo de 3% |
| 100 | 24 horas | 24h45 | média de 99,9%; mínimo de 97% |

Nesses cenários sem retries, o maior total diário foi de 768 leituras estimadas
de documentos e 288 tentativas de gravação. São contagens do simulador, não
medições faturadas nem limites universais. Com atraso alternado de dois minutos,
o intervalo mínimo durável recusou metade das 96 chamadas diárias planejadas,
reduzindo as admissões a 48; o primeiro ciclo de 30 vídeos levou 14h32. O cron
não garante execução pontual, e uma cadência nominal de quinze minutos não
garante que todas as capas permaneçam válidas. URLs assinadas curtas e respostas
429 continuam exigindo fallback; não se deve ampliar sua validade artificialmente.
A escolha final da cadência depende da sonda real e da quantidade de vídeos.

### Resultado da sonda única de 11/12/2026

A [sonda manual](https://github.com/rafaelcpalhano/project-site-shorts/actions/runs/48901650756)
foi executada uma vez, após o CI aprovado do commit `2e0f549`, e realizou três
chamadas externas, sem gravações ou acesso ao Firestore. Twitch respondeu HTTP
200, confirmou o clipe e retornou miniatura tecnicamente válida. O prazo de
604800 segundos corresponde à política local de sete dias; não comprova que
a imagem ficará acessível por todo esse período.

TikTok também respondeu HTTP 200 e confirmou o vídeo, mas a miniatura não foi
aceita pelo fluxo atual. Não houve 429 nessa amostra e o prazo da miniatura
não pôde ser medido. O resultado agregado não distingue campo ausente, URL
recusada pelo validador ou assinatura expirada/inválida. São hipóteses, não
causas confirmadas. A sonda não preserva respostas nem URLs assinadas, portanto
não permite recuperar esse detalhe retroativamente. Não houve repetição.

O job terminou em vermelho porque exige miniatura válida nas duas plataformas;
o CI de segurança e regressão do pacote passou. Isso não indica falha do site
ou rejeição de publicação do vídeo. Nenhum validador foi afrouxado. O próximo
passo é preparar um diagnóstico que registre somente o motivo fixo da recusa,
sem URL completa, e avaliar uma nova amostra TikTok sob autorização específica.
A rotina automática permanece desligada; os resultados atuais não a aprovam.

### Diagnóstico TikTok restrito

O modo manual `tiktok-diagnostic` fixa a mesma amostra e permite no máximo uma
consulta oEmbed, sem Twitch, credenciais, Firestore, imagens ou gravações. O modo
anterior das duas plataformas permanece disponível. A resposta é lida uma vez
pelo adaptador existente; somente um motivo fixo é retido no relatório:
`thumbnail-missing`, `url-rejected`, `expiry-invalid`, `expiry-expired`,
`thumbnail-valid` ou uma falha de transporte/resposta. Metadados sem confirmação
do vídeo não recebem um diagnóstico de miniatura válida. Não são registrados
URL, host, assinatura, título, canal, resposta bruta ou exceções do provedor.

O diagnóstico reutiliza os validadores atuais e não amplia domínios permitidos,
validade de assinatura ou políticas de publicação. O prazo é avaliado após a
leitura dos metadados.

### Resultado do diagnóstico único de 13/12/2026

O pacote `db2d5ae` passou no CI antes da
[consulta única TikTok](https://github.com/rafaelcpalhano/project-site-shorts/actions/runs/49114262181),
executada no modo `tiktok-diagnostic`, tentativa 1. A resposta HTTP 200 confirmou
o vídeo, mas retornou `thumbnail-missing`: o campo `thumbnail_url` estava ausente,
nulo ou vazio. Nenhuma URL de miniatura chegou à validação de domínio ou prazo;
nessa amostra a recusa não decorreu de assinatura expirada, domínio bloqueado ou
limite HTTP 429. Não é possível concluir que todos os vídeos TikTok tenham esse
comportamento nem atribuir retroativamente o mesmo motivo à sonda anterior.

Houve uma chamada externa e zero gravações, sem Twitch, credenciais, Firestore,
download de imagens, repetição ou deploy do site. O job encerrou com código 1
por não obter miniatura válida; o CI de segurança e regressão do pacote passou.
Não foi possível medir um prazo de validade. A rotina automática continua
desligada: repetir a renovação não garante uma capa que o provedor não forneceu.

O próximo passo é avaliar uma alternativa suportada para obter a imagem, ou
uma segunda amostra legítima sob autorização específica, preservando a capa do
jogo como fallback. Ampliar a validade ou relaxar domínios não resolve um campo
ausente. O diagnóstico foi concluído; a obtenção de miniaturas TikTok permanece
pendente, sem alteração das validações de publicação de vídeos.

### Rotina exclusiva YouTube/Twitch — pacote local de 14/12/2026

O proprietário aprovou renovar automaticamente YouTube e Twitch, mantendo a
postagem sem login e a capa do jogo como alternativa quando a miniatura TikTok
não estiver disponível. O executor Node ignora candidatos TikTok antes de
consultar provedores ou modificar miniaturas. Não remove miniaturas TikTok
persistidas: elas continuam sujeitas à validade normal na leitura pública.
O cursor avança também em páginas compostas apenas por TikToks. O fluxo de
publicação e a composição do Worker não mudam.

O pacote usa o workflow existente, com agenda UTC nos minutos 7, 22, 37 e 52.
Cada execução examina até cinco candidatos e tenta renovar no máximo uma
miniatura elegível; não atualiza todos os vídeos a cada quinze minutos. Mantém
o intervalo durável de quinze minutos, teto de 96 admissões/dia UTC, backoff de
seis horas por vídeo indisponível, lease, orçamento de até 24 chamadas externas
com reserva de limpeza e prazo total do executor. Imagens ainda válidas são
preservadas quando o provedor falha. Só a miniatura de vídeos YouTube/Twitch e
o estado auxiliar da manutenção podem ser gravados por esse fluxo.

A variável de repositório `CLIPZONE_THUMBNAILS_SCHEDULE_ENABLED` deve ser
exatamente `true` para admitir eventos agendados. Ausência, `false` ou outro
valor mantém a agenda sem execução do job. O manual continua exigindo sua
confirmação explícita. O CLI também verifica evento, repositório, branch main,
caminho do workflow, opt-in e cron exato. Checkout usa o SHA do evento; ações
permanecem fixadas por SHA, com token contents:read, sem instalação de pacotes,
deploy, upload de artefato ou permissões adicionais. Reutiliza as três chaves
já cadastradas somente na etapa do executor; não abre arquivos locais de chave.

Preparação local não significa ativação. Antes do envio, revisar o pacote;
após publicação autorizada, confirmar o CI e os planos/quotas, e só então
habilitar a variável. Para interromper futuras execuções agendadas, definir a
variável como `false`; uma execução já iniciada pode terminar dentro de seus
limites. Isso não restaura ou apaga dados já atualizados. O Worker permanece
sem cron, com ranking/jobs gerais desligados.

O runner padrão de repositório público é gratuito conforme a
[documentação de cobrança do GitHub](https://docs.github.com/en/actions/concepts/billing-and-usage).
A cadência não é garantida: o GitHub pode atrasar ou descartar eventos, e
repositórios públicos podem ter agendas desativadas após 60 dias sem atividade,
conforme a [documentação de eventos](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
Não foi criado mecanismo de atividade artificial. Leituras/gravações no
Firestore e consultas de APIs continuam consumindo as franquias existentes;
a estimativa anterior não equivale à cobrança medida. Muitos vídeos ou falhas
podem alongar o ciclo. A rotina não garante capa original TikTok.

### Política por fonte — correção local de 14/12/2026, ainda não publicada

A regra anterior de sete dias confundia necessidade de revalidar com necessidade
de ocultar a imagem. O candidato separa essas decisões, sem baixar ou hospedar
cópias e sem alterar autenticação, publicação ou fontes permitidas.

| Fonte | Renovação passa a ser necessária | Limite local de exibição sem nova confirmação |
| --- | --- | --- |
| YouTube | 6 dias após obtenção | 28 dias |
| Twitch | 18 horas após obtenção | 24 horas |
| TikTok | Não participa da rotina automática | Até 7 dias, limitado pela assinatura quando houver |

Esses números são decisões conservadoras do Clipzone, não garantias de duração
da CDN. O YouTube exige atualização ou exclusão de dados armazenados conforme
[III.E.4 de suas políticas](https://developers.google.com/youtube/terms/developer-policies#e.-handling-youtube-data-and-content).
A [Twitch limita cópias e exige atualização dos dados](https://legal.twitch.com/en/legal/developer-agreement/);
a janela de 24 horas evita ampliar a retenção de miniaturas sem autorização.
Esta correção de exibição não certifica toda a política de retenção do banco.

A leitura reconhece a janela legada exata de sete dias do YouTube sem assinatura,
calculando o limite a partir da data original; não inventa nova consulta nem
reescreve registros. Para Twitch, aplica o limite atual também às miniaturas
legadas. Prazos explícitos menores e x-expires continuam prevalecendo; URLs
assinadas vencidas não são recuperadas por tolerância. Campos, domínios, HTTPS,
identidade, validação e alternativa por falha de carregamento permanecem ativos.

Falhas transitórias da renovação preservam a imagem somente até seu limite;
não atualizam a data de obtenção nem prolongam a janela. Ao atingir o limite ou
falhar a imagem, o card usa a capa do jogo ou a ilustração de indisponibilidade.
Não há garantia de que todas as capas continuem visíveis se o agendamento não
executar, a fonte remover conteúdo ou o volume superar a capacidade da rotina.

O pacote precisa atualizar API e frontend juntos: clientes antigos ainda
recusam janelas acima de sete dias. Não inclui migração do banco ou mudança no
cron; a ausência de disparos agendados permanece uma pendência independente.
