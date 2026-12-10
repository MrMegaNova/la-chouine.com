import { Link } from 'react-router-dom';
import { CONTACT_EMAIL } from '@/components/layout/Footer';

// Page « Confidentialité » (#311) : données collectées, finalités, durées de
// conservation et droits. Toute nouvelle collecte doit y être ajoutée.
const P = { lineHeight: 1.65, color: 'var(--cream-2)' } as const;
const H = { fontFamily: 'var(--serif)', fontSize: 22, marginBottom: 8, marginTop: 26 } as const;
const LINK = { color: 'var(--gold-soft)' } as const;

export default function Privacy() {
  return (
    <div className="wrap" style={{ maxWidth: 760, paddingTop: 40, paddingBottom: 60 }}>
      <h1 className="section-title">Confidentialité</h1>
      <p className="section-sub">Ce que la-chouine.com enregistre, pourquoi, et pour combien de temps.</p>

      <div className="panel">
        <h2 style={{ ...H, marginTop: 0 }}>Responsable</h2>
        <p style={P}>
          Le site est édité par un particulier, à titre non commercial. Pour toute question
          ou demande : <a href={`mailto:${CONTACT_EMAIL}`} style={LINK}>{CONTACT_EMAIL}</a>.
        </p>

        <h2 style={H}>Votre compte</h2>
        <p style={P}>
          Si vous créez un compte : pseudo, adresse email, mot de passe (enregistré sous une
          forme chiffrée, illisible même pour nous), parties jouées (date, durée, résultat),
          classement, badges et amis. Ces données servent au jeu, et à des statistiques
          internes sur l'activité du site (temps de jeu, fréquentation, retour des joueurs)
          que seul l'administrateur consulte. Si vous participez à un tournoi, votre pseudo et
          vos résultats apparaissent dans son classement public, et vous recevez un rappel par
          email une heure avant le début. Votre adresse email sert aussi à vous annoncer chaque
          nouveau tournoi. Ces deux envois sont désactivables dans votre profil. Vos données sont conservées tant que le
          compte existe et sont effacées quand vous le supprimez depuis votre{' '}
          <Link to="/profil" style={LINK}>profil</Link>. Vos parties restent alors dans
          l'historique de vos adversaires sous le nom « Ancien joueur ».
        </p>

        <h2 style={H}>Chat en partie</h2>
        <p style={P}>
          Pendant une partie en ligne, vous pouvez écrire à votre adversaire. Vos messages
          sont filtrés automatiquement : un message contenant une insulte, un lien, une adresse
          email ou un numéro de téléphone n'est pas transmis. Les messages, transmis ou non, sont
          enregistrés avec leur date, leur auteur et leur destinataire, pour que l'administrateur
          puisse vérifier un comportement abusif. Ils sont <b>conservés 30 jours</b> puis
          effacés automatiquement, et supprimés avec votre compte. Vous pouvez désactiver le
          chat dans votre <Link to="/profil" style={LINK}>profil</Link>.
        </p>
        <p style={P}>
          Vous pouvez signaler votre adversaire pendant la partie ou juste après. Le
          signalement (motif, précisions, auteur, joueur et partie concernés) est examiné par
          l'administrateur seul, avec les messages de la partie et le comportement en ligne du
          joueur signalé (parties, abandons, messages refusés). Les messages d'une partie
          signalée sont gardés jusqu'à la décision, même au-delà de 30 jours. L'administrateur
          peut avertir un joueur, lui couper le chat ou suspendre son jeu en ligne pour une
          durée donnée ; le joueur en est informé à sa connexion. Signalements et sanctions
          sont conservés tant que le compte existe.
        </p>

        <h2 style={H}>Connexion avec Google, Facebook ou Apple</h2>
        <p style={P}>
          Si vous choisissez ce mode de connexion, le service choisi nous transmet votre
          identifiant chez lui, votre adresse email et votre prénom (proposé comme pseudo). Nous
          ne recevons ni votre mot de passe, ni vos contacts, ni vos publications, et nous ne
          publions rien en votre nom. Ces données suivent les règles de votre compte ci-dessus.
          Le service choisi sait, de son côté, que vous vous êtes connecté à la-chouine.com.
        </p>

        <h2 style={H}>Mesure d'audience</h2>
        <p style={P}>
          Pour savoir combien de personnes visitent le site et d'où elles viennent, chaque
          page vue est enregistrée sur notre serveur, sans outil tiers ni cookie :
        </p>
        <ul style={{ ...P, paddingLeft: 18 }}>
          <li>
            la page visitée, la date, le site d'où vous arrivez et, si vous avez suivi un lien
            d'une de nos campagnes (affiche, publication), le nom de cette campagne ;
          </li>
          <li>le type d'appareil (ordinateur, tablette ou téléphone) ;</li>
          <li>
            votre adresse IP, <b>conservée 30 jours</b> puis effacée automatiquement, et la
            localisation approximative qu'on en déduit (pays, région, ville), conservée
            ensuite sans l'adresse IP ;
          </li>
          <li>votre pseudo, si vous êtes connecté.</li>
        </ul>
        <p style={P}>
          Pour comprendre comment le site est utilisé et l'améliorer, nous suivons aussi le
          parcours d'une visite :
        </p>
        <ul style={{ ...P, paddingLeft: 18 }}>
          <li>
            un numéro de visite tiré au hasard, gardé par votre navigateur le temps de
            l'onglet (stockage de session, effacé à sa fermeture), qui relie entre elles les
            pages d'une même visite ;
          </li>
          <li>le temps passé sur chaque page, quand elle est affichée à l'écran ;</li>
          <li>
            quelques actions : bouton de l'accueil choisi, partie lancée, terminée ou
            abandonnée (avec sa variante et le moment de l'abandon), recherche d'un adversaire
            en ligne et durée d'attente, ouverture des règles, inscription commencée ou
            terminée, et les messages des erreurs techniques rencontrées. Ces actions sont{' '}
            <b>conservées 13 mois</b>, sans adresse IP.
          </li>
        </ul>
        <p style={P}>
          Les clics sur l'encart de la page d'accueil (partager, copier le lien, fermer) sont
          seulement comptés, sans rien qui vous identifie. Quand vous fermez l'encart, votre
          navigateur garde ce choix jusqu'au prochain changement de son texte. Il retient aussi
          que vous avez déjà lancé une partie, pour ne proposer le niveau Débutant qu'à la
          toute première.
        </p>
        <p style={P}>
          Ces informations ne sont ni vendues ni partagées. Pour ne pas être mesuré, activez
          dans votre navigateur l'option « Ne pas me suivre » (Do Not Track) ou le Global
          Privacy Control : le site n'enregistre alors plus vos visites ni vos actions.
        </p>

        <h2 style={H}>Vos droits</h2>
        <p style={P}>
          Vous pouvez demander à consulter, corriger ou effacer vos données, ou vous opposer
          à la mesure d'audience, en écrivant à{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} style={LINK}>{CONTACT_EMAIL}</a>. Vous pouvez
          aussi saisir la CNIL (cnil.fr).
        </p>

        <h2 style={H}>Crédits</h2>
        <p style={P}>
          La localisation est calculée sur notre serveur, sans envoyer votre adresse à
          personne. Ce site utilise les données GeoLite2 créées par MaxMind, disponibles
          sur <a href="https://www.maxmind.com" target="_blank" rel="noreferrer noopener" style={LINK}>maxmind.com</a>,
          et, en secours, la base{' '}
          <a href="https://db-ip.com" target="_blank" rel="noreferrer noopener" style={LINK}>IP Geolocation by DB-IP</a>{' '}
          (licence CC BY 4.0).
        </p>
      </div>
    </div>
  );
}
